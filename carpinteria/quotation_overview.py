"""Short descriptions and outstanding pricing, derived for existing and new requests."""
import re
import unicodedata
from datetime import datetime, timedelta, timezone


# Reinicio de las dos bandejas de La Casa del Carpintero, 05/12/2026
# 19:24 en Uruguay. El corte no altera el estado comercial ni el histórico.
CASA_QUEUE_RESET_AT = datetime(2026, 12, 5, 22, 24, 46, tzinfo=timezone.utc)


def _queue_timestamp(value):
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace('Z', '+00:00'))
        except ValueError:
            return None
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _after_casa_queue_reset(doc: dict, *event_fields: str) -> bool:
    if doc.get('brand_id', 'casa') != 'casa':
        return True
    # created_at covers old records without a recorded price/order event.
    # Do not use updated_at: any unrelated edit would revive old work.
    return any(
        (event := _queue_timestamp(doc.get(field))) is not None and event >= CASA_QUEUE_RESET_AT
        for field in ('created_at', *event_fields)
    )


def _normalized(text: str) -> str:
    return ''.join(c for c in unicodedata.normalize('NFKD', text.casefold()) if not unicodedata.combining(c))


def request_label(doc: dict) -> str:
    products = list(doc.get('items') or [])
    molduras = list(doc.get('moldura_quotes') or [])
    summary = str(doc.get('order_summary') or '')
    descriptions = ' '.join(str(p.get(k) or '') for p in products + molduras for k in ('name', 'description', 'family', 'material'))
    text = _normalized(descriptions + ' ' + summary)
    kinds = re.findall(r'\b(?:puertas?|muebles?|molduras?|mesas?|sillas?|placares?|placards?|armarios?|escritorios?|estantes?|estanterias?|repisas?|mostradores?|contramarcos?|ventanas?|zocalos?|listones?|barrotes?|varillas?|contravidrios?|cocinas?|bibliotecas?|portones?|escaleras?|cajoneras?|tableros?|marcos?)\b', text)
    kinds = list(dict.fromkeys(kinds))
    if not kinds and molduras:
        kinds = ['molduras']
    if len(kinds) > 1:
        # A mixed request should not look as if it contains only the first item.
        return f'{kinds[0]} y {kinds[1]}'
    material = re.search(r'\b(?:eucaliptus|eucalyptus|eucalipto|pino|roble|cedro|lapacho|mdf|melamin\w*|compensado|fenolico|hierro)\b', text)
    if kinds:
        label = kinds[0]
        if material:
            wood = material.group()
            if wood.startswith('melamin'):
                wood = 'melamina'
            if wood in {'eucalyptus', 'eucalipto'}:
                wood = 'eucaliptus'
            label += ' ' + wood
        return label
    fallback = next((str(p.get('name') or '').strip() for p in products if p.get('name')), summary.strip())
    return ' '.join(fallback.split()[:3]) or 'Sin detalle aún'


def _before_pricing_cutoff(doc: dict) -> bool:
    if doc.get('year') and doc.get('month'):
        return (int(doc['year']), int(doc['month'])) < (2026, 9)
    created = doc.get('created_at')
    if isinstance(created, str):
        created = datetime.fromisoformat(created.replace('Z', '+00:00'))
    if isinstance(created, datetime):
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        local = created.astimezone(timezone(timedelta(hours=-3)))
        return (local.year, local.month) < (2026, 9)
    return False


def needs_pricing(doc: dict) -> bool:
    return not _before_pricing_cutoff(doc) and _needs_pricing(doc)


def needs_sending(doc: dict) -> bool:
    return (not doc.get('send_queue_archived_at')
            and _after_casa_queue_reset(doc, 'approved_quotes_updated_at', 'final_quote_updated_at')
            and not _before_pricing_cutoff(doc)
            and pricing_status(doc) == 'priced')


def waiting_for_customer(doc: dict, now: datetime) -> bool:
    if (not doc.get('client_sent') or (doc.get('deposit_amount') or 0) > 0
            or doc.get('client_accepted') == 'no' or doc.get('order_number')
            or doc.get('ready_to_deliver') or doc.get('delivered')):
        return False
    if doc.get('source_type') in {'compras_estatales', 'manual_pliego'}:
        return False
    sent_at = doc.get('client_sent_at')
    if isinstance(sent_at, str):
        try:
            sent_at = datetime.fromisoformat(sent_at.replace('Z', '+00:00'))
        except ValueError:
            return False
    if not isinstance(sent_at, datetime):
        return False
    if sent_at.tzinfo is None:
        sent_at = sent_at.replace(tzinfo=timezone.utc)
    return sent_at <= now < sent_at + timedelta(days=30)


def order_in_progress(doc: dict) -> bool:
    has_order = bool(str(doc.get('order_number') or '').strip())
    has_deposit = (doc.get('deposit_amount') or 0) > 0
    closed = doc.get('ready_to_deliver') and doc.get('delivered') and doc.get('final_payment_amount') is not None
    return (has_order and has_deposit and not closed and not doc.get('order_queue_archived_at')
            and _after_casa_queue_reset(doc, 'order_created_at'))


def _needs_pricing(doc: dict) -> bool:
    if doc.get('source_type') in {'compras_estatales', 'manual_pliego'}:
        return False
    if (doc.get('order_number') or doc.get('delivered') or doc.get('ready_to_deliver')
            or doc.get('client_sent') or doc.get('client_accepted') in {'yes', 'no'}):
        return False
    keys = [f"item:{item.get('code')}" for item in doc.get('items') or []]
    keys += [f'moldura:{i}' for i, _ in enumerate(doc.get('moldura_quotes') or [])]
    amounts = doc.get('approved_quote_amounts') or {}
    if keys:
        return any((amounts.get(key) or 0) <= 0 for key in keys)
    # Old requests may only contain a written description and a single final price.
    return bool(str(doc.get('order_summary') or '').strip()) and not (doc.get('final_quote_amount') or 0) > 0


def pricing_status(doc: dict) -> str:
    if doc.get('client_accepted') == 'no':
        return 'rejected'
    if doc.get('delivered'):
        return 'delivered'
    if doc.get('order_number') or doc.get('ready_to_deliver') or doc.get('client_accepted') == 'yes':
        return 'accepted'
    if doc.get('client_sent'):
        return 'sent'
    if doc.get('source_type') in {'compras_estatales', 'manual_pliego'}:
        return 'tender'
    if _needs_pricing(doc):
        return 'historical' if _before_pricing_cutoff(doc) else 'pending'
    if doc.get('items') or doc.get('moldura_quotes') or (doc.get('final_quote_amount') or 0) > 0:
        return 'priced'
    return 'draft'
