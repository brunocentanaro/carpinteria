"""One-time Casa queue cleanup; defaults to preview and never changes commercial status."""

import argparse
import json
from datetime import datetime, timezone

from carpinteria.quotation_overview import needs_sending, order_in_progress


CASA = {"$or": [{"brand_id": "casa"}, {"brand_id": {"$exists": False}}]}
QUEUES = {
    "por_enviar": (needs_sending, "send_queue_archived_at"),
    "en_curso": (order_in_progress, "order_queue_archived_at"),
}


def snapshot(coll):
    columns = {key: [] for key in QUEUES}
    for doc in coll.find(CASA, {"messages": 0}):
        for key, (eligible, _) in QUEUES.items():
            if eligible(doc):
                columns[key].append((doc["_id"], doc.get("updated_at")))
    return columns


def reset_queues(coll, *, expected=None):
    columns = snapshot(coll)
    counts = {key: len(docs) for key, docs in columns.items()}
    if expected is None:
        return {"mode": "preview", "counts": counts}
    if counts != expected:
        raise ValueError(f"No se cambió ningún pedido. Esperados: {expected}; encontrados: {counts}")
    now = datetime.now(timezone.utc)
    archived = {key: 0 for key in QUEUES}
    for key, docs in columns.items():
        field = QUEUES[key][1]
        for doc_id, updated_at in docs:
            result = coll.update_one(
                {"_id": doc_id, "updated_at": updated_at, field: None, **CASA},
                {"$set": {field: now}},
            )
            archived[key] += result.modified_count
    return {"mode": "apply", "archived": archived,
            "remaining": {key: len(docs) for key, docs in snapshot(coll).items()}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--expect-unsent", type=int)
    parser.add_argument("--expect-orders", type=int)
    args = parser.parse_args()
    if args.apply and (args.expect_unsent is None or args.expect_orders is None):
        parser.error("--apply requiere --expect-unsent y --expect-orders")
    from dotenv import load_dotenv
    from carpinteria.db import collection

    load_dotenv()
    expected = {"por_enviar": args.expect_unsent, "en_curso": args.expect_orders} if args.apply else None
    try:
        result = reset_queues(collection("quotation_sessions"), expected=expected)
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(result, ensure_ascii=False))
    if args.apply and any(result["remaining"].values()):
        parser.exit(2, "Quedaron pedidos visibles; revisá si hubo cambios o ingresos durante el corte.\n")


if __name__ == "__main__":
    main()
