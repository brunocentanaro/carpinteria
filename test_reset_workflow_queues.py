import unittest
from datetime import timedelta
from types import SimpleNamespace

from carpinteria.quotation_overview import CASA_QUEUE_RESET_AT, needs_sending, order_in_progress, pricing_status, waiting_for_customer
from carpinteria.reset_workflow_queues import CASA, reset_queues

BEFORE = CASA_QUEUE_RESET_AT - timedelta(minutes=1)
AFTER = CASA_QUEUE_RESET_AT + timedelta(minutes=1)


class Collection:
    def __init__(self):
        self.docs = [
            {"_id": 1, "brand_id": "casa", "final_quote_amount": 100, "created_at": AFTER},
            {"_id": 2, "brand_id": "casa", "order_number": "0007", "deposit_amount": 75, "created_at": AFTER},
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
        coll.docs.append({"_id": 5, "final_quote_amount": 200, "created_at": AFTER})
        self.assertEqual(reset_queues(coll)["counts"], {"por_enviar": 1, "en_curso": 0})

    def test_count_mismatch_prevents_all_changes(self):
        coll = Collection()
        original = [doc.copy() for doc in coll.docs]
        with self.assertRaises(ValueError):
            reset_queues(coll, expected={"por_enviar": 1, "en_curso": 5})
        self.assertEqual(coll.docs, original)

    def test_deployed_cutoff_hides_backlog_not_history(self):
        quote = {"brand_id": "casa", "created_at": BEFORE, "final_quote_amount": 100, "updated_at": AFTER}
        order = {"brand_id": "casa", "created_at": BEFORE, "order_number": "02", "deposit_amount": 50, "updated_at": AFTER}
        self.assertFalse(needs_sending(quote))
        self.assertFalse(order_in_progress(order))
        self.assertEqual(pricing_status(quote), "priced")
        self.assertEqual(pricing_status(order), "accepted")
        self.assertTrue(waiting_for_customer({**quote, "client_sent": True, "client_sent_at": BEFORE}, AFTER))

    def test_new_price_or_order_in_an_existing_quote_enters_the_queue(self):
        quote = {"brand_id": "casa", "created_at": BEFORE, "final_quote_amount": 100}
        self.assertTrue(needs_sending({**quote, "final_quote_updated_at": AFTER.isoformat()}))
        self.assertTrue(needs_sending({**quote, "approved_quotes_updated_at": AFTER.isoformat()}))
        order = {**quote, "order_number": "03", "deposit_amount": 100, "order_created_at": AFTER}
        self.assertTrue(order_in_progress(order))
        self.assertFalse(order_in_progress({**order, "ready_to_deliver": True, "delivered": True, "final_payment_amount": 100}))

    def test_other_brand_is_not_subject_to_the_cutoff(self):
        self.assertTrue(needs_sending({"brand_id": "pirone", "created_at": BEFORE, "final_quote_amount": 100}))
        self.assertTrue(order_in_progress({"brand_id": "pirone", "created_at": BEFORE, "order_number": "99", "deposit_amount": 1}))
