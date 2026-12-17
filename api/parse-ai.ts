import { GoogleGenAI } from "@google/genai";

interface VercelReq {
  method?: string;
  body?: { messagesText?: string };
}

interface VercelRes {
  status: (code: number) => { json: (data: unknown) => void };
}

export default async function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    const messagesText = req.body?.messagesText;
    if (typeof messagesText !== "string" || !messagesText.trim()) {
      res.status(400).json({ error: "messagesText is required" });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(400).json({ error: "GEMINI_API_KEY is not configured in Vercel environment variables." });
      return;
    }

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

    res.status(200).json({ ordersPayload });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI parsing failed";
    res.status(500).json({ error: message });
  }
}
