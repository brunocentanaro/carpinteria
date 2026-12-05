import base64
import unittest
from unittest.mock import MagicMock, patch

from carpinteria import quotation_session as quotes, quote_workfiles as workfiles


class QuoteProductManagementTest(unittest.TestCase):
    def setUp(self):
        self.store = MagicMock()
        self.store.find_one.return_value = {
            "_id": "quote-1",
            "items": [{"code": "M1"}, {"code": "M2"}],
            "moldura_quotes": [{"description": "Primera"}, {"description": "Segunda"}],
            "approved_quote_amounts": {"item:M1": 100, "item:M2": 500, "moldura:0": 300, "moldura:1": 400},
            "client_sent": True,
            "approval_status": "approved",
        }
        self.store.update_one.return_value.modified_count = 1
        for patcher in (patch.object(quotes, "_coll", return_value=self.store), patch.object(quotes, "get_session")):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_remove_item_keeps_other_prices_and_archives_removed_price(self):
        quotes.remove_quote_product("quote-1", "m1", actor="staff")
        _, changes = self.store.update_one.call_args.args
        self.assertEqual(changes["$set"]["items"], [{"code": "M2"}])
        self.assertFalse(changes["$set"]["client_sent"])
        self.assertEqual(changes["$set"]["approval_status"], "pending")
        self.assertEqual(changes["$set"]["approved_quote_amounts"]["item:M2"], 500)
        record = changes["$push"]["removed_quote_products"]
        self.assertEqual(record["pricing"]["approved_quote_amounts"], 100)
        self.assertEqual(record["removed_by"], "staff")

    def test_remove_moldura_keeps_successor_price(self):
        quotes.remove_quote_product("quote-1", "moldura:0")
        changes = self.store.update_one.call_args.args[1]["$set"]
        self.assertEqual(changes["moldura_quotes"], [{"description": "Segunda"}])
        self.assertEqual(changes["approved_quote_amounts"]["moldura:0"], 400)
        self.assertNotIn("moldura:1", changes["approved_quote_amounts"])

    def test_cannot_remove_from_order_with_deposit(self):
        self.store.find_one.return_value["deposit_amount"] = 1
        with self.assertRaises(ValueError):
            quotes.remove_quote_product("quote-1", "M1")
        self.store.update_one.assert_not_called()

    def test_usd_price_requires_matching_uyu_and_persists_both(self):
        self.store.find_one.return_value.update(client_sent=False, approval_status="pending")
        fields = {
            "approved_quote_amounts": {"item:M1": 3067.72},
            "approved_quote_usd": {"item:M1": {"amount": 75.10, "rate": 40.8485}},
        }
        quotes.update_commercial_status("quote-1", fields)
        changes = self.store.update_one.call_args.args[1]["$set"]
        self.assertEqual(changes["approved_quote_usd"], fields["approved_quote_usd"])
        self.assertEqual(changes["approved_quote_amounts"], fields["approved_quote_amounts"])
        fields["approved_quote_amounts"]["item:M1"] = 75.10
        with self.assertRaises(ValueError):
            quotes.update_commercial_status("quote-1", fields)


class QuoteWorkfilesTest(unittest.TestCase):
    @patch.object(workfiles, "collection")
    def test_same_name_upload_creates_new_version_and_download_is_scoped(self, collection):
        storage = collection.return_value
        payload = {"action": "quote_workfile_upload", "session_id": "quote-1",
                   "actor": "staff", "filename": "Presupuesto.xlsx"}
        for version in (b"first", b"second"):
            result = workfiles.handle_quote_workfiles({**payload, "content": base64.b64encode(version).decode()})
            self.assertEqual(result, {"ok": True})
        first, second = [call.args[0] for call in storage.insert_one.call_args_list]
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(first["filename"], second["filename"])
        self.assertEqual(first["content"], b"first")
        storage.find_one.return_value = second
        downloaded = workfiles.handle_quote_workfiles({"action": "quote_workfiles", "session_id": "quote-1", "file_id": second["id"]})
        self.assertEqual(base64.b64decode(downloaded["content"]), b"second")
        self.assertEqual(storage.find_one.call_args.args[0], {"session_id": "quote-1", "id": second["id"]})


if __name__ == "__main__":
    unittest.main()
