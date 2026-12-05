import base64
from datetime import datetime, timezone
from uuid import uuid4

from carpinteria.db import collection

MAX_BYTES = 5 * 1024 * 1024
ALLOWED = {"xlsx", "xls", "xlsm", "ods", "csv", "pdf", "docx", "doc", "odt", "txt"}


def handle_quote_workfiles(data: dict) -> dict:
    files = collection("quotation_workfiles")
    session_id = data["session_id"]
    files.create_index([("session_id", 1), ("created_at", -1)])
    scope = {"session_id": session_id}
    if data["action"] == "quote_workfile_upload":
        filename = str(data.get("filename") or "").replace("\\", "/").split("/")[-1][:180]
        if "." not in filename or filename.rsplit(".", 1)[1].lower() not in ALLOWED:
            return {"error": "Formato de archivo no admitido"}
        try:
            blob = base64.b64decode(data["content"], validate=True)
        except ValueError:
            return {"error": "Archivo inválido"}
        if not 0 < len(blob) <= MAX_BYTES:
            return {"error": "El archivo debe tener entre 1 byte y 5 MB"}
        files.insert_one({**scope, "id": uuid4().hex, "filename": filename,
                          "created_at": datetime.now(timezone.utc).isoformat(),
                          "uploaded_by": data["actor"], "size": len(blob), "content": blob})
        return {"ok": True}
    if data.get("file_id"):
        doc = files.find_one({**scope, "id": data["file_id"]}, {"_id": 0})
        if doc is None:
            return {"error": "Archivo no encontrado"}
        return {"filename": doc["filename"], "content": base64.b64encode(doc["content"]).decode("ascii")}
    rows = files.find(scope, {"_id": 0, "session_id": 0, "content": 0}).sort("created_at", -1)
    return {"files": list(rows)}
