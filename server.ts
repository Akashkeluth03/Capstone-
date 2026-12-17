import "dotenv/config";
import express from "express";
import fs from "fs/promises";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { GoogleGenAI } from "@google/genai";

const execFileAsync = promisify(execFile);
const ROOT_DIR = process.cwd();
const MESSAGES_PATH = path.join(ROOT_DIR, "messages.txt");
const ORDERS_JSON_PATH = path.join(ROOT_DIR, "orders.json");
const OUTPUTS_DIR = path.join(ROOT_DIR, "outputs");
const PYTHON_SCRIPT = path.join(ROOT_DIR, "baker_planner.py");

const DOWNLOADABLE_FILES: Record<string, string> = {
  "order_table.csv": path.join(OUTPUTS_DIR, "order_table.csv"),
  "bills_and_dues.csv": path.join(OUTPUTS_DIR, "bills_and_dues.csv"),
  "baking_plan.csv": path.join(OUTPUTS_DIR, "baking_plan.csv"),
  "replies.csv": path.join(OUTPUTS_DIR, "replies.csv"),
  "meera_bakery_plan.xlsx": path.join(OUTPUTS_DIR, "meera_bakery_plan.xlsx"),
  "orders.json": ORDERS_JSON_PATH,
  "messages.txt": MESSAGES_PATH,
};

async function runPythonPlanner(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("python3", [PYTHON_SCRIPT, ...args], {
    cwd: ROOT_DIR,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // GET /api/state — load messages.txt, orders.json, and deterministic Step 2+3 output
  app.get("/api/state", async (_req, res) => {
    try {
      const messagesText = await fs.readFile(MESSAGES_PATH, "utf-8");
      let ordersExists = true;
      try {
        await fs.access(ORDERS_JSON_PATH);
      } catch {
        ordersExists = false;
      }

      const raw = await runPythonPlanner(ordersExists ? ["--from-orders", "--json"] : ["--json"]);
      const parsed = JSON.parse(raw);
      res.json({
        messagesText,
        ordersPayload: parsed.orders_payload,
        result: parsed.result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load bakery planner state";
      res.status(500).json({ error: message });
    }
  });

  // POST /api/run-from-messages — save messages.txt, run Step 1 -> Step 2 -> Step 3
  app.post("/api/run-from-messages", async (req, res) => {
    try {
      const { messagesText } = req.body as { messagesText?: string };
      if (typeof messagesText !== "string") {
        res.status(400).json({ error: "messagesText must be a string" });
        return;
      }
      await fs.writeFile(MESSAGES_PATH, messagesText.trimEnd() + "\n", "utf-8");
      const raw = await runPythonPlanner(["--json"]);
      const parsed = JSON.parse(raw);
      res.json({
        messagesText,
        ordersPayload: parsed.orders_payload,
        result: parsed.result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to parse messages and run planner";
      res.status(500).json({ error: message });
    }
  });

  // POST /api/run-from-orders — save reviewed orders.json and rerun deterministic Python Step 2+3
  app.post("/api/run-from-orders", async (req, res) => {
    try {
      const { ordersPayload } = req.body as { ordersPayload?: Record<string, unknown> };
      if (!ordersPayload || typeof ordersPayload !== "object" || !Array.isArray(ordersPayload.records)) {
        res.status(400).json({ error: "ordersPayload must contain a records array" });
        return;
      }
      await fs.writeFile(ORDERS_JSON_PATH, JSON.stringify(ordersPayload, null, 2), "utf-8");
      const raw = await runPythonPlanner(["--from-orders", "--json"]);
      const parsed = JSON.parse(raw);
      res.json({
        ordersPayload: parsed.orders_payload,
        result: parsed.result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to recalculate from orders.json";
      res.status(500).json({ error: message });
    }
  });

  // POST /api/parse-ai — Step 1 only via Gemini (@google/genai Interactions API) -> orders.json -> Step 2 Python
  app.post("/api/parse-ai", async (req, res) => {
    try {
      const { messagesText } = req.body as { messagesText?: string };
      if (typeof messagesText !== "string" || !messagesText.trim()) {
        res.status(400).json({ error: "messagesText is required" });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(400).json({ error: "GEMINI_API_KEY is not configured in environment secrets." });
        return;
      }

      await fs.writeFile(MESSAGES_PATH, messagesText.trimEnd() + "\n", "utf-8");

      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const systemInstruction = `You extract WhatsApp bakery messages for Meera's Home Bakery in Bengaluru into structured JSON records.
Reference date: 2026-12-16 (Wednesday). Tomorrow = 2026-12-17, Fri = 2026-12-18, Sat = 2026-12-19, Sun = 2026-12-20.
Do NOT perform any price arithmetic or totals. Only interpret each message cleanly:
- message_type: "order" | "correction" | "cancellation" | "payment" | "vague" | "question"
- products must use exact keys: "chocolate_truffle_cake" (unit "kg"), "red_velvet_cake" (unit "kg"), "brownie" (unit "pcs"), "cupcake" (unit "pcs"), "cookie_jar" (unit "jar").
- eggless: "y" or "n"
- time_of_day: "HH:MM" (24h) if a specific time is mentioned, or "morning"/"afternoon"/"evening" if only period is given, or null if no time/period is mentioned.
- pickup_delivery: "pickup" or "delivery" or null.`;

      const interaction = await ai.interactions.create({
        model: "gemini-4-hydrogen",
        input: `Parse each line of these WhatsApp messages (format: time | sender | text) into orders.json records:\n\n${messagesText}`,
        system_instruction: systemInstruction,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              records: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    message_id: { type: "string" },
                    timestamp: { type: "string" },
                    customer: { type: "string" },
                    message_type: { type: "string" },
                    payment_amount: { type: "integer" },
                    items: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          product: { type: "string" },
                          label: { type: "string" },
                          quantity: { type: "number" },
                          unit: { type: "string" },
                          eggless: { type: "string" },
                        },
                        required: ["product", "label", "quantity", "unit", "eggless"],
                      },
                    },
                    quantity: { type: ["string", "null"] },
                    eggless: { type: "string" },
                    date: { type: ["string", "null"] },
                    time_of_day: { type: ["string", "null"] },
                    pickup_delivery: { type: ["string", "null"] },
                    area: { type: ["string", "null"] },
                    status: { type: "string" },
                    notes: { type: "string" },
                  },
                  required: ["message_id", "timestamp", "customer", "message_type", "items", "eggless", "status", "notes"],
                },
              },
            },
            required: ["records"],
          },
        },
      });

      const rawJson = interaction.output_text?.trim();
      if (!rawJson) {
        throw new Error("Empty response returned from Gemini parser.");
      }
      const parsedAi = JSON.parse(rawJson) as { records: unknown[] };
      const ordersPayload = {
        reference_date: "2026-12-16",
        reference_datetime: "2026-12-16 18:30",
        source_file: "messages.txt",
        records: parsedAi.records,
      };

      await fs.writeFile(ORDERS_JSON_PATH, JSON.stringify(ordersPayload, null, 2), "utf-8");
      const pyRaw = await runPythonPlanner(["--from-orders", "--json"]);
      const pyParsed = JSON.parse(pyRaw);

      res.json({
        messagesText,
        ordersPayload: pyParsed.orders_payload,
        result: pyParsed.result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "AI parsing failed";
      res.status(500).json({ error: message });
    }
  });

  // POST /api/run-tests — run Python hand-verification test suite (--test)
  app.post("/api/run-tests", async (_req, res) => {
    try {
      const output = await runPythonPlanner(["--from-orders", "--test"]);
      res.json({ output });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Verification run failed";
      res.status(500).json({ error: message });
    }
  });

  // GET /api/download/:filename — export CSV, XLSX, orders.json, or messages.txt
  app.get("/api/download/:filename", async (req, res) => {
    const filePath = DOWNLOADABLE_FILES[req.params.filename];
    if (!filePath) {
      res.status(404).json({ error: "Unknown export file" });
      return;
    }
    try {
      await fs.access(filePath);
      res.download(filePath, req.params.filename);
    } catch {
      res.status(404).json({ error: "File not generated yet. Run the planner first." });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(ROOT_DIR, "dist")));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(ROOT_DIR, "dist", "index.html"));
    });
  }

  app.listen(3000, "0.0.0.0", () => {
    console.log("Meera's Bakery Planner server running on http://0.0.0.0:3000");
  });
}

startServer();
