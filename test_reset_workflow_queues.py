import unittest
from types import SimpleNamespace

from carpinteria.reset_workflow_queues import CASA, reset_queues


class Collection:
    def __init__(self):
        self.docs = [
            {"_id": 1, "brand_id": "casa", "final_quote_amount": 100},
            {"_id": 2, "brand_id": "casa", "order_number": "0007", "deposit_amount": 75},
            {"_id": 3, "brand_id": "pirone", "order_number": "0008", "deposit_amount": 75},
            {"_id": 4, "brand_id": "casa", "client_sent": True},
        ]

    def find(self, query, projection):
        assert query == CASA and projection == {"messages": 0}
        return (doc for doc in self.docs if doc.get("brand_id", "casa") == "casa")

    def update_one(self, query, update):
        assert query["$or"] == CASA["$or"]
        for doc in self.find(CASA, {"messages": 0}):
            if all(doc.get(k) == v for k, v in query.items() if k != "$or"):
                doc.update(update["$set"])
                return SimpleNamespace(modified_count=1)
        return SimpleNamespace(modified_count=0)


class ResetWorkflowQueuesTests(unittest.TestCase):
    def test_only_queue_markers_are_written_and_new_items_still_appear(self):
        coll = Collection()
        original = [doc.copy() for doc in coll.docs]
        self.assertEqual(reset_queues(coll)["counts"], {"por_enviar": 1, "en_curso": 1})
        self.assertEqual(coll.docs, original)
        self.assertEqual(reset_queues(coll, expected={"por_enviar": 1, "en_curso": 1})["remaining"],
                         {"por_enviar": 0, "en_curso": 0})
        for before, after in zip(original, coll.docs):
            self.assertEqual(before, {k: v for k, v in after.items()
                                      if k not in {"send_queue_archived_at", "order_queue_archived_at"}})
        self.assertEqual(coll.docs[2:], original[2:])
        coll.docs.append({"_id": 5, "final_quote_amount": 200})
        self.assertEqual(reset_queues(coll)["counts"], {"por_enviar": 1, "en_curso": 0})

    def test_count_mismatch_prevents_all_changes(self):
        coll = Collection()
        original = [doc.copy() for doc in coll.docs]
        with self.assertRaises(ValueError):
            reset_queues(coll, expected={"por_enviar": 1, "en_curso": 5})
        self.assertEqual(coll.docs, original)
