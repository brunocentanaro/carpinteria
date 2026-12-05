import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from carpinteria.quotation_overview import CASA_QUEUE_RESET_AT, request_label, needs_pricing, order_in_progress, pricing_status, waiting_for_customer
from carpinteria import quotation_session as sessions
from carpinteria.cli_api import handle_session_list


class QuotationOverviewTests(unittest.TestCase):
    def test_order_stays_in_progress_until_ready_delivered_and_paid(self):
        order = {'id': 'open', 'deposit_amount': 50, 'order_number': '00124', 'order_created_at': CASA_QUEUE_RESET_AT}
        ready = {**order, 'id': 'ready', 'ready_to_deliver': True}
        delivered = {**ready, 'id': 'delivered', 'delivered': True}
        closed = {**delivered, 'id': 'closed', 'final_payment_amount': 0}
        self.assertFalse(order_in_progress({**order, 'order_number': ''}))
        self.assertFalse(order_in_progress({**order, 'deposit_amount': None}))
        coll = MagicMock()
        coll.find.return_value.sort.return_value = [order, ready, delivered, closed]
        with patch.object(sessions, '_coll', return_value=coll):
            result = handle_session_list({'in_progress_only': True, 'limit': 2,
                                          'brand_id': 'casa', 'user_id': 'felipe', 'area': 'personal'})
            self.assertEqual(result['pending_count'], 3)
            self.assertTrue(result['has_more'])
            self.assertEqual([row['id'] for row in result['sessions']], ['open', 'ready'])
            self.assertEqual(coll.find.call_args.args[0]['user_id'], 'felipe')
            self.assertIn('closed', [row['id'] for row in sessions.list_sessions()])

    def test_marking_sent_moves_quote_to_waiting_list(self):
        doc = {'id': 'quote', 'brand_id': 'casa', 'approval_status': 'approved',
               'created_at': CASA_QUEUE_RESET_AT,
               'client_details_confirmed': True, 'items': [{'code': 'P1'}],
               'approved_quote_amounts': {'item:P1': 100}}
        coll = MagicMock()
        coll.find_one.side_effect = lambda *_args: doc.copy()
        coll.find.return_value.sort.return_value = [doc]
        coll.update_one.side_effect = lambda _query, change: doc.update(change['$set'])
        with patch.object(sessions, '_coll', return_value=coll), patch.object(sessions, 'get_session'):
            self.assertEqual(len(sessions.list_sessions(unsent_only=True)), 1)
            self.assertEqual(sessions.list_sessions(waiting_only=True), [])
            sessions.update_commercial_status('quote', {'client_sent': True, 'client_sent_by': 'felipe'})
            self.assertEqual(sessions.list_sessions(unsent_only=True), [])
            team_rows = sessions.list_sessions(user_id='admin', brand_id='casa', area='administracion', waiting_only=True)
            self.assertNotIn('user_id', coll.find.call_args.args[0])
            self.assertEqual([r['id'] for r in team_rows], ['quote'])
            self.assertEqual(team_rows[0]['client_sent_by'], 'felipe')
            sent_at = doc['client_sent_at']
            self.assertEqual(team_rows[0]['client_sent_at'], sent_at)
            sessions.update_commercial_status('quote', {'client_sent': True, 'client_sent_by': 'admin'})
            self.assertEqual(doc['client_sent_at'], sent_at)
            self.assertEqual(doc['client_sent_by'], 'felipe')

    def test_casa_first_deposit_and_paper_order_are_saved_together(self):
        coll = MagicMock()
        coll.find_one.return_value = {
            'brand_id': 'casa', 'client_sent': True, 'approval_status': 'approved',
            'client_details_confirmed': True, 'items': [{'code': 'P1'}],
            'approved_quote_amounts': {'item:P1': 100},
            'approved_quote_tax_modes': {'item:P1': 'included'},
        }
        fields = {'deposit_amount': 50, 'payment_status': 'deposit',
                  'client_accepted': 'yes', 'confirmed_quote_keys': ['item:P1']}
        with patch.object(sessions, '_coll', return_value=coll), patch.object(sessions, 'get_session'):
            with self.assertRaisesRegex(ValueError, 'orden en papel'):
                sessions.update_commercial_status('test', fields)
            coll.update_one.assert_not_called()
            sessions.update_commercial_status('test', {**fields, 'order_number': ' 00248 '})
        saved = coll.update_one.call_args.args[1]['$set']
        self.assertEqual(saved['deposit_amount'], 50)
        self.assertEqual(saved['order_number'], '00248')
        self.assertIsNotNone(saved['order_created_at'])

    def test_casa_records_send_and_moves_to_order_only_after_saving_deposit_and_number(self):
        doc = {
            'id': 'flow', 'brand_id': 'casa', 'created_at': CASA_QUEUE_RESET_AT,
            'approval_status': 'pending', 'client_details_confirmed': True,
            'client_name': 'Cliente', 'client_phone': '099000000', 'order_summary': 'Puerta',
            'items': [{'code': 'P1'}],
        }
        coll = MagicMock()
        coll.find_one.side_effect = lambda *_args: doc.copy()
        coll.find.return_value.sort.return_value = [doc]

        def update(_filter, change):
            doc.update(change['$set'])
            return MagicMock(matched_count=1)

        coll.update_one.side_effect = update
        with patch.object(sessions, '_coll', return_value=coll), patch.object(sessions, 'get_session'):
            with self.assertRaisesRegex(ValueError, 'aval'):
                sessions.update_commercial_status('flow', {'client_sent': True})
            coll.update_one.assert_not_called()
            doc['approved_quote_amounts'] = {'item:P1': 100}
            doc['approved_quote_tax_modes'] = {'item:P1': 'included'}
            self.assertEqual(len(sessions.list_sessions(unsent_only=True)), 1)
            sessions.update_commercial_status('flow', {'client_sent': True, 'client_sent_by': 'personal'})
            self.assertEqual(doc['approval_status'], 'approved')
            self.assertEqual(doc['client_sent_by'], 'personal')
            self.assertEqual(sessions.list_sessions(unsent_only=True), [])
            self.assertEqual(len(sessions.list_sessions(waiting_only=True)), 1)
            payment = {'client_accepted': 'yes', 'confirmed_quote_keys': ['item:P1'], 'payment_status': 'deposit', 'deposit_amount': 50}
            with self.assertRaisesRegex(ValueError, 'orden en papel'):
                sessions.update_commercial_status('flow', payment)
            self.assertEqual(len(sessions.list_sessions(waiting_only=True)), 1)
            sessions.update_commercial_status('flow', {**payment, 'order_number': '0078'})
            self.assertEqual(sessions.list_sessions(waiting_only=True), [])
            self.assertEqual([row['id'] for row in sessions.list_sessions(in_progress_only=True)], ['flow'])

    def test_waiting_only_covers_first_30_days_without_changing_history(self):
        sent = datetime.now(timezone.utc) - timedelta(days=1)
        recent = {'id': 'recent', 'client_sent': True, 'client_sent_at': sent}
        expired = {**recent, 'id': 'expired', 'client_sent_at': sent - timedelta(days=30)}
        legacy = {'id': 'legacy', 'client_sent': True}
        self.assertTrue(waiting_for_customer(recent, sent + timedelta(days=30, seconds=-1)))
        self.assertFalse(waiting_for_customer(recent, sent + timedelta(days=30)))
        self.assertFalse(waiting_for_customer({**recent, 'deposit_amount': 50}, sent))
        coll = MagicMock()
        coll.find.return_value.sort.return_value = [recent, expired, legacy]
        with patch.object(sessions, '_coll', return_value=coll):
            self.assertEqual([row['id'] for row in sessions.list_sessions(waiting_only=True)], ['recent'])
            self.assertEqual([row['id'] for row in sessions.list_sessions()], ['recent', 'expired', 'legacy'])

    def test_september_cutoff_includes_future_months_and_preserves_history(self):
        for date, expected in [('2026-09-01T02:59:59Z', False), ('2026-09-01T03:00:00Z', True), ('2027-01-01T12:00:00Z', True)]:
            doc = {'order_summary': 'Puerta', 'created_at': date}
            self.assertEqual(needs_pricing(doc), expected)
            self.assertEqual(pricing_status(doc), 'pending' if expected else 'historical')
        old = {'id': 'august', 'year': 2026, 'month': 8, 'order_summary': 'Puerta', 'updated_at': datetime(2026, 10, 5, tzinfo=timezone.utc)}
        self.assertFalse(needs_pricing(old))
        coll = MagicMock()
        coll.find.return_value.sort.return_value = [old]
        with patch.object(sessions, '_coll', return_value=coll):
            self.assertEqual(len(sessions.list_sessions()), 1)
            self.assertEqual(sessions.list_sessions(pending_only=True), [])

    def test_tenders_are_excluded_but_remain_in_history(self):
        for source in ['compras_estatales', 'manual_pliego']:
            doc = {'id': source, 'source_type': source, 'items': [{'code': 'p', 'name': 'Puerta'}]}
            with self.subTest(source=source):
                self.assertFalse(needs_pricing(doc))
                self.assertEqual(pricing_status(doc), 'tender')
                coll = MagicMock()
                coll.find.return_value.sort.return_value = [doc]
                with patch.object(sessions, '_coll', return_value=coll):
                    self.assertEqual(len(sessions.list_sessions()), 1)
                    self.assertEqual(sessions.list_sessions(pending_only=True), [])

    def test_distinct_price_and_lifecycle_labels(self):
        examples = [({}, 'draft'), ({'order_summary': 'Puerta'}, 'pending'),
                    ({'order_summary': 'Puerta', 'final_quote_amount': 500}, 'priced'),
                    ({'client_sent': True}, 'sent'), ({'client_accepted': 'no'}, 'rejected'),
                    ({'order_number': '22'}, 'accepted'), ({'delivered': True}, 'delivered')]
        for doc, expected in examples:
            with self.subTest(expected=expected):
                self.assertEqual(pricing_status(doc), expected)
                self.assertEqual(needs_pricing(doc), expected == 'pending')

    def test_short_labels_from_products_and_existing_written_requests(self):
        examples = [
            ({'items': [{'name': 'Puerta de entrada', 'material': 'Eucalyptus'}]}, 'puerta eucaliptus'),
            ({'order_summary': 'Necesito cotizar un mueble melamínico de 2 metros'}, 'mueble melamina'),
            ({'moldura_quotes': [{'material': 'Pino', 'description': 'Perfil 10x45'}]}, 'molduras pino'),
            ({'items': [{'name': 'Mesa'}, {'name': 'Sillas'}]}, 'mesa y sillas'),
            ({}, 'Sin detalle aún'),
        ]
        for doc, expected in examples:
            with self.subTest(doc=doc):
                self.assertEqual(request_label(doc), expected)
                self.assertLessEqual(len(request_label(doc).split()), 3)

    def test_only_manual_prices_resolve_pending_and_every_product_is_required(self):
        doc = {'items': [{'code': 'P1', 'last_quote': {'total': 2000}}], 'moldura_quotes': [{'total': 500}]}
        self.assertTrue(needs_pricing(doc))
        doc['approved_quote_amounts'] = {'item:P1': 1000}
        self.assertTrue(needs_pricing(doc))
        doc['approved_quote_amounts']['moldura:0'] = 500
        self.assertFalse(needs_pricing(doc))
        doc['approved_quote_amounts']['moldura:0'] = 0
        self.assertTrue(needs_pricing(doc))

    def test_closed_and_empty_requests_do_not_count(self):
        self.assertFalse(needs_pricing({}))
        for field, value in [('client_sent', True), ('client_accepted', 'no'), ('client_accepted', 'yes'), ('order_number', '23'), ('ready_to_deliver', True), ('delivered', True)]:
            self.assertFalse(needs_pricing({'order_summary': 'Puerta', field: value}))
        self.assertTrue(needs_pricing({'order_summary': 'Puerta'}))
        self.assertFalse(needs_pricing({'order_summary': 'Puerta', 'final_quote_amount': 500}))

    def test_pending_counts_since_september_without_changing_access_scope(self):
        coll = MagicMock()
        coll.find.return_value.sort.return_value = [
            {'id': 'empty'},
            {'id': 'old', 'order_summary': 'Puerta', 'created_at': datetime(2025, 1, 1, tzinfo=timezone.utc)},
            {'id': 'new', 'order_summary': 'Mesa'},
        ]
        with patch.object(sessions, '_coll', return_value=coll):
            result = handle_session_list({'pending_only': True, 'current_month': True, 'limit': 1, 'user_id': 'felipe', 'brand_id': 'casa', 'area': 'personal'})
        self.assertEqual(result['pending_count'], 1)
        self.assertEqual(result['sessions'][0]['id'], 'new')
        self.assertFalse(result['has_more'])
        self.assertEqual(coll.find.call_args.args[0]['user_id'], 'felipe')
        self.assertIn({'brand_id': 'casa'}, coll.find.call_args.args[0]['$or'])

    def test_summary_is_also_present_in_normal_history(self):
        row = sessions._session_row({'id': 'old', 'items': [{'code': 'p', 'name': 'Puerta', 'material': 'Pino'}]})
        self.assertEqual(row['request_label'], 'puerta pino')
        self.assertTrue(row['needs_pricing'])

    def test_complete_price_moves_to_unsent_before_order_approval(self):
        doc = {'id': 'quote', 'created_at': CASA_QUEUE_RESET_AT, 'items': [{'code': 'P1'}, {'code': 'P2'}],
               'approval_status': 'pending', 'approved_quote_amounts': {'item:P1': 100}}
        params = {'user_id': 'felipe', 'brand_id': 'casa', 'area': 'personal'}
        coll = MagicMock()
        coll.find.return_value.sort.return_value = [doc]
        with patch.object(sessions, '_coll', return_value=coll):
            self.assertEqual(handle_session_list({**params, 'pending_only': True})['pending_count'], 1)
            self.assertEqual(handle_session_list({**params, 'unsent_only': True})['pending_count'], 0)
            doc['approved_quote_amounts']['item:P2'] = 200
            self.assertEqual(handle_session_list({**params, 'pending_only': True})['pending_count'], 0)
            result = handle_session_list({**params, 'unsent_only': True})
            self.assertEqual(result['pending_count'], 1)
            self.assertEqual(result['sessions'][0]['id'], 'quote')
            self.assertEqual(coll.find.call_args.args[0]['user_id'], 'felipe')
            doc['client_sent'] = True
            self.assertEqual(handle_session_list({**params, 'unsent_only': True})['pending_count'], 0)

    def test_unsent_excludes_old_tenders_and_already_resolved_quotes(self):
        docs = [
            {'id': 'old', 'year': 2026, 'month': 8, 'final_quote_amount': 500},
            {'id': 'tender', 'source_type': 'compras_estatales', 'final_quote_amount': 500},
            {'id': 'accepted', 'client_accepted': 'yes', 'final_quote_amount': 500},
            {'id': 'rejected', 'client_accepted': 'no', 'final_quote_amount': 500},
        ]
        coll = MagicMock()
        coll.find.return_value.sort.return_value = docs
        with patch.object(sessions, '_coll', return_value=coll):
            self.assertEqual(sessions.list_sessions(unsent_only=True), [])

    def test_casa_queue_counts_start_at_zero_without_losing_backlog(self):
        old = CASA_QUEUE_RESET_AT - timedelta(seconds=1)
        quotes = [{'id': f'quote-{i}', 'brand_id': 'casa', 'created_at': old, 'final_quote_amount': 100} for i in range(140)]
        orders = [{'id': f'order-{i}', 'brand_id': 'casa', 'created_at': old,
                   'order_number': str(i), 'order_created_at': old, 'deposit_amount': 50} for i in range(5)]
        rows = quotes + orders
        coll = MagicMock()
        coll.find.return_value.sort.return_value = rows
        params = {'brand_id': 'casa', 'area': 'administracion'}
        with patch.object(sessions, '_coll', return_value=coll):
            self.assertEqual(handle_session_list({**params, 'unsent_only': True})['pending_count'], 0)
            self.assertEqual(handle_session_list({**params, 'in_progress_only': True})['pending_count'], 0)
            self.assertEqual(len(sessions.list_sessions(brand_id='casa', limit=None)), 145)
            quotes[0]['approved_quotes_updated_at'] = CASA_QUEUE_RESET_AT
            orders[0]['order_created_at'] = CASA_QUEUE_RESET_AT
            self.assertEqual(handle_session_list({**params, 'unsent_only': True})['pending_count'], 1)
            self.assertEqual(handle_session_list({**params, 'in_progress_only': True})['pending_count'], 1)
        coll.update_one.assert_not_called()


if __name__ == '__main__':
    unittest.main()
