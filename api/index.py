import io
import json
import sys
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import baker_planner  # noqa: E402

TMP_DIR = Path("/tmp/meera_bakery")
TMP_MESSAGES = TMP_DIR / "messages.txt"
TMP_ORDERS = TMP_DIR / "orders.json"
TMP_OUTPUTS = TMP_DIR / "outputs"


def _ensure_tmp_seed() -> None:
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    TMP_OUTPUTS.mkdir(parents=True, exist_ok=True)
    if not TMP_MESSAGES.exists() and (ROOT_DIR / "messages.txt").exists():
        TMP_MESSAGES.write_text((ROOT_DIR / "messages.txt").read_text(encoding="utf-8"), encoding="utf-8")
    if not TMP_ORDERS.exists() and (ROOT_DIR / "orders.json").exists():
        TMP_ORDERS.write_text((ROOT_DIR / "orders.json").read_text(encoding="utf-8"), encoding="utf-8")


class handler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw) if raw.strip() else {}

    def do_GET(self) -> None:
        try:
            _ensure_tmp_seed()
            parsed_url = urlparse(self.path)
            path = parsed_url.path

            if path == "/api/state":
                messages_text = TMP_MESSAGES.read_text(encoding="utf-8")
                if TMP_ORDERS.exists():
                    orders_payload = baker_planner.load_orders_json(TMP_ORDERS)
                else:
                    orders_payload = baker_planner.parse_messages_to_orders_json(TMP_MESSAGES, TMP_ORDERS)
                result = baker_planner.run_pipeline(orders_payload, TMP_OUTPUTS)
                self._send_json(
                    200,
                    {
                        "messagesText": messages_text,
                        "ordersPayload": orders_payload,
                        "result": result,
                    },
                )
                return

            if path.startswith("/api/download/"):
                filename = path.split("/api/download/", 1)[1]
                allowed = {
                    "order_table.csv": (TMP_OUTPUTS / "order_table.csv", "text/csv; charset=utf-8"),
                    "bills_and_dues.csv": (TMP_OUTPUTS / "bills_and_dues.csv", "text/csv; charset=utf-8"),
                    "baking_plan.csv": (TMP_OUTPUTS / "baking_plan.csv", "text/csv; charset=utf-8"),
                    "replies.csv": (TMP_OUTPUTS / "replies.csv", "text/csv; charset=utf-8"),
                    "meera_bakery_plan.xlsx": (
                        TMP_OUTPUTS / "meera_bakery_plan.xlsx",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                    "orders.json": (TMP_ORDERS, "application/json; charset=utf-8"),
                    "messages.txt": (TMP_MESSAGES, "text/plain; charset=utf-8"),
                }
                if filename not in allowed:
                    self._send_json(404, {"error": "Unknown export file"})
                    return
                target_path, content_type = allowed[filename]
                if not target_path.exists():
                    # Generate outputs on demand if cold start
                    orders_payload = (
                        baker_planner.load_orders_json(TMP_ORDERS)
                        if TMP_ORDERS.exists()
                        else baker_planner.parse_messages_to_orders_json(TMP_MESSAGES, TMP_ORDERS)
                    )
                    baker_planner.run_pipeline(orders_payload, TMP_OUTPUTS)
                data = target_path.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            self._send_json(404, {"error": f"Not found: {path}"})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})

    def do_POST(self) -> None:
        try:
            _ensure_tmp_seed()
            parsed_url = urlparse(self.path)
            path = parsed_url.path
            body = self._read_json_body()

            if path == "/api/run-from-messages":
                messages_text = body.get("messagesText")
                if not isinstance(messages_text, str):
                    self._send_json(400, {"error": "messagesText must be a string"})
                    return
                TMP_MESSAGES.write_text(messages_text.rstrip() + "\n", encoding="utf-8")
                orders_payload = baker_planner.parse_messages_to_orders_json(TMP_MESSAGES, TMP_ORDERS)
                result = baker_planner.run_pipeline(orders_payload, TMP_OUTPUTS)
                self._send_json(
                    200,
                    {
                        "messagesText": messages_text,
                        "ordersPayload": orders_payload,
                        "result": result,
                    },
                )
                return

            if path == "/api/run-from-orders":
                orders_payload = body.get("ordersPayload")
                if not isinstance(orders_payload, dict) or not isinstance(orders_payload.get("records"), list):
                    self._send_json(400, {"error": "ordersPayload must contain a records array"})
                    return
                TMP_ORDERS.write_text(json.dumps(orders_payload, indent=2), encoding="utf-8")
                result = baker_planner.run_pipeline(orders_payload, TMP_OUTPUTS)
                self._send_json(
                    200,
                    {
                        "ordersPayload": orders_payload,
                        "result": result,
                    },
                )
                return

            if path == "/api/run-tests":
                orders_payload = body.get("ordersPayload")
                if not isinstance(orders_payload, dict) or not isinstance(orders_payload.get("records"), list):
                    orders_payload = (
                        baker_planner.load_orders_json(TMP_ORDERS)
                        if TMP_ORDERS.exists()
                        else baker_planner.parse_messages_to_orders_json(TMP_MESSAGES, TMP_ORDERS)
                    )
                result = baker_planner.run_pipeline(orders_payload, TMP_OUTPUTS)
                buf = io.StringIO()
                with redirect_stdout(buf):
                    baker_planner.print_full_report(result)
                    baker_planner.run_verification_tests(result)
                self._send_json(200, {"output": buf.getvalue()})
                return

            self._send_json(404, {"error": f"Not found: {path}"})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})
