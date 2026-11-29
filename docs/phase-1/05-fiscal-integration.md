# 05 — SmartOne Cashbox Fiscal Integration & Local Fiscal Bridge

Primary reference: *SmartOne Cashbox Fiscal API v4.1* (AZ Smart, rev. 15.09.2026), min. app **v4.17.99**, support `integrations@azsmart.az`. Nothing below adds endpoints, fields or codes that are not in that document; every point where the document is ambiguous is flagged **⚠** and listed in [06 §2.3](06-roadmap-and-open-questions.md#23-az-smart--smartone-cashbox).

## 1. Component layout

```mermaid
flowchart LR
  subgraph API["apps/api — FiscalModule"]
    FP[FiscalPort<br/>used by Sales/POS/Cash]
    FS[FiscalService<br/>validation, state machine]
    Q[DeviceCommandQueue<br/>Postgres row lock / device]
    AD[SmartOneAdapter v4.1]
    TR{Transport}
    GW[BridgeGateway WSS]
    DH[DirectHttpTransport<br/>non-prod only]
    REC[ReconciliationService]
  end
  subgraph PKG["packages/smartone (pure)"]
    PB[PayloadBuilder]
    SG[Signer]
    CV[Converters qəpik / qty×1000]
    EM[ErrorCodeMap]
  end
  FP --> FS --> Q --> AD
  AD --> PB & SG & CV & EM
  AD --> TR
  TR --> GW --> BR[Local Fiscal Bridge] --> DEV[(SmartOne :8008)]
  TR --> DH --> TEST[(Test env 5.134.48.45:10155)]
  REC --> Q
```

`FiscalProviderAdapter` interface (one implementation now: `SmartOneV41Adapter`):
```ts
interface FiscalProviderAdapter {
  readonly provider: 'SMARTONE_V4_1';
  build(op: FiscalOperation, input: FiscalCommandInput): BuiltCommand; // pure; JSON + data + sign
  parse(op: FiscalOperation, httpStatus: number, body: string): FiscalResult; // never throws on unknown fields
  classify(result: FiscalResult): 'SUCCEEDED' | 'FAILED_DEFINITIVE' | 'UNKNOWN';
  isSideEffecting(op: FiscalOperation): boolean; // governs retry policy
}
```

## 2. Wire format (from PDF §2.1)

| Item | Value |
|---|---|
| Transport | HTTP **POST** `http://{ip}:{port}/{endpoint}`, default port **8008** |
| Body | `data=<…>&sign=<…>` (⚠ Content-Type not stated; assume `application/x-www-form-urlencoded`) |
| `data` | Base64 of the UTF-8 JSON request |
| `sign` | see §3 |
| URL-encoding | PDF: "`=` sign is url-encoded before sending". ⚠ The PDF example encodes `=` → `%3D` but leaves `+` unencoded. Strategy is a config flag (`EQUALS_ONLY` per PDF example vs. `RFC3986_FULL`), decided by a test against the test environment. |
| Serial | Packet `STX(0x02) · data · CRC32 · ETX(0x03)`, `0x03 → 0x20` escaping, extra param `Command` = endpoint. ⚠ CRC32 representation/byte order, what "data" contains on serial, and response framing are not specified → serial deferred until clarified. |
| Test env | IP `5.134.48.45`, port `10155`, MerchantId supplied in the PDF → stored **only** in the staging secret store / developer `.env.local`, never committed. |

## 3. Signing (verified)

The PDF describes the signature as `sha1(data + merchantID) → base64encode → URL encode`. "data" is ambiguous (raw JSON or Base64?). I reproduced the PDF §4 example to settle it:

| Hypothesis | SHA1 result | Matches PDF `fce95529…a49`? |
|---|---|---|
| SHA1(raw JSON + merchantID) | `7253832c…a246` | ❌ |
| **SHA1(Base64(JSON) + merchantID)** | `fce95529d72466191683e02b17a8b1204c165a49` | ✅ |
| SHA1(URL-encoded Base64 + merchantID) | `1d267f75…6849` | ❌ |

And the `sign` value in the PDF, `ZmNlOTU1…OQ%3D%3D`, decodes to the ASCII string `fce95529…a49`. So Base64 is applied to the **lowercase hex digest text**, not the 20 raw digest bytes.

**Normative algorithm:**
```
json      = UTF8(JSON.stringify(request))          // exact bytes are what we sign; no re-serialisation after signing
dataB64   = base64(json)                            // standard alphabet, with '=' padding
digestHex = lowercase_hex( SHA1( ASCII(dataB64 + merchantID) ) )
signB64   = base64( ASCII(digestHex) )
body      = "data=" + urlenc(dataB64) + "&sign=" + urlenc(signB64)
```
This becomes the first unit test (golden vector = PDF §4 example, MerchantID `9662a13f…d402`).

⚠ The PDF also mentions a "static API key" (page 2 note) that is not used in any request or in the signature. Not implemented until AZ Smart explains it. The MerchantID and the API key are treated as distinct secrets.

## 4. Code mappings (PDF §2.3, §2.4, p. iii)

**Tax codes** (`itemTaxes[].taxCode`) — stored on `TaxRate.fiscalTaxCode`, chosen by the accountant, never derived in code:

| Code | Label in PDF |
|---|---|
| `4` | ƏDV 18% |
| `6` | ƏDV-dən azad |
| `1` | Sadə vergi 2% |
| `3` | Sadə vergi 8% |
| `7` | Ticarət əlavəsi 18% — requires `itemMarginSum` (markup over cost, qəpik) |

If trade-margin taxation is **not** used, `itemMarginSum` / `itemMarginPrice` are omitted (or null), per PDF p.5.

**Unit codes** (`itemUnitCode`, a string): `0` piece · `1` kg · `2` litre · `3` m · `4` m² · `5` m³ — stored on `Unit.fiscalUnitCode`. A product whose unit has no fiscal code cannot be fiscalized (validation error before sending).

**Payment codes** (`extraPayments[].code`, `totalPayments[].code`):

| SmartOne | Meaning | ERP `PaymentMethod` |
|---|---|---|
| `C` | nağd | CASH |
| `V` | kart | CARD |
| `N` | nağdsız | BANK_TRANSFER (⚠ vs. CARD — confirm when to use N vs V) |
| `D` | nisyə | CREDIT |
| `B` | bonus | BONUS |

Mapping into the `/sale` body: `payments.cashAmount` ← CASH, `payments.cashlessAmount` ← CARD+BANK_TRANSFER, `payments.creditAmount` ← CREDIT, `payments.prepaymentAmount` ← PREPAYMENT; BONUS goes to `extraPayments` with code `B`. ⚠ The PDF gives both a `payments` object and an `extraPayments` array without saying when each is used or whether they may overlap — **we will not send overlapping amounts**; the exact split is confirmed in the test-env spike.

## 5. Conversion layer (`packages/money`)

| ERP | SmartOne | Rule |
|---|---|---|
| `Decimal(19,2)` AZN | integer qəpik | `x × 100`; **throws** if the result is not an integer |
| `Decimal(19,3)` qty | integer `itemQty` | `x × 1000`; throws if not an integer |
| Line net amount | `itemAmount` | ⚠ assumed *after* discount ("ödəniləcək məbləğ" = amount payable), `discount` sent separately for display |
| Document total | `amount` | must equal Σ`itemAmount` (else device code 4); checked before sending |
| Payments | `cashAmount` + … | must equal `amount` (else code 8) |
| `docTime`/`printTime` | `"yyyy-MM-dd hh:mm:ss"` | parsed in `Asia/Baku`; ⚠ `hh` (12-hour?) assumed to mean 24-hour `HH` |

Rounding happens **once**, in the sale calculation engine (line totals rounded HALF_UP to qəpik, document total = Σ rounded lines). The converter never rounds.

## 6. Endpoint coverage

| Endpoint | Side-effecting | ERP trigger | Request source fields | Response handling |
|---|---|---|---|---|
| /sale | yes | POS checkout / sale complete | Sale + lines + taxes + payments; `wsName` = register code, `departmentName`, `employeeName` = cashier snapshot, `docNumber` = sale number; `creditContract`, `prepayDocID` when relevant | Persist FiscalReceipt (documentID, fiscalID, fiscalNum, docTime, printTime, docStatus, rrn, auth, cardNum masked, checkNum, totalPayments) |
| /refund | yes | Sale return | As /sale + `parentDocID` = original fiscalID | As /sale |
| /rollback | yes | Cancel fiscalized sale | `documentID` (SmartOne documentID, or fiscalID when "kassa olmadan" ⚠), `employeeName` | codes 0,1,2,3,5,6,9,10 |
| /prepay | yes | Advance payment | as PDF example (incl. `itemAttr`, `documentExtID` ⚠ undocumented semantics) | ⚠ response not documented → stored raw; fiscalID extracted if present |
| /creditpay | yes | Installment against credit sale | `parentDocID`, `documentID`, `creditContract`, `wsName`, `employeeName`, `amount`, `currency`, `extraPayments[{code C/V, assortCode, amount}]` | codes 1–13 as /sale |
| /x_report | no (read + print) | Manager / reconciliation | `departmentName` | Store full counters snapshot (used for reconciliation) |
| /open_shift, /close_shift | yes | Shift open/close | `employeeName`, `departmentCode`, … | shiftID / fiscalShiftID; ⚠ close codes 24, 26, 27 undocumented |
| /check_shift | no | Before first sale, health check | `employeeName` | `isShiftOpen` is the **string** "true"/"false" |
| /deposit, /withdraw | yes | Cash in/out | `docNumber`, `employeeName`, `amount`, `currency`, `departmentCode` | ⚠ response not documented; withdraw code 9 = insufficient cash (conflicts with generic 9 "document not found") |
| /get_info | no | Device page | `employeeName` | Stored raw (OFD-dependent) |
| /dates_report | no (prints) | Period report | `dateFrom`, `dateFor` (sic) | code only |
| /check_copy | no (prints) | Receipt copy, reconciliation | `documentID` = **fiscal number** | items + totalPayments → verifies a receipt exists |
| /reprint | no* | Print error recovery | `{}` | *re-prints last *unprinted* receipt — no new fiscal document |
| /correct_period | yes | Correction receipt (approved) | `date_start`, `date_stop` (`yyyy-MM-dd HH:mm:ss`), `cashAmount`, `cashlessAmount`, `taxCode`, `employeeName` | ⚠ response not documented |
| /rollback_correction | yes | Cancel correction | `documentID` (correction fiscal ID), `employeeName` | ⚠ |
| /control_tape | no (prints) | Control tape | `{}` | ⚠ |
| /audit | ⚠ | Accounting check on device | `pincode` (entered by user per call; never persisted or logged) | ⚠ |

**Error code map** (from PDF): 0 OK · 1 auth · 2 JSON · 3 missing params · 4 total ≠ items · 5 internal · 6 shift not open (*"Dəyişiklik açılmayıb"* is a mistranslation of "смена") · 7 payment type unsupported · 8 not fully paid · 9 document not found · 10 document not fiscalized · 11 cash payment refundable only in cash · 12/16 tax rate mismatch · 13 credit payment single type only · 18 returned item not in sale · 19 return qty too large · 20 prepay doc not given · 21 prepay receipt not found · 22 shift exceeded hour limit · 23 bank terminal not connected · 25 payment app not connected. Unknown codes → `FAILED_DEFINITIVE` only if the HTTP exchange completed and `code ≠ 0`; ⚠ the meaning of non-zero `printError` alongside `code = 0` (fiscalized but not printed?) → treated as **SUCCEEDED + print warning**, operator offered `/reprint`.

Definitive classification rules:
- HTTP 200 + parseable body + `code = 0` → SUCCEEDED.
- HTTP 200 + parseable body + `code ≠ 0` → FAILED (safe to correct and resend as a **new** transaction, after the user acts).
- Connection refused / DNS / device unreachable **before** request bytes were written → FAILED (not sent) — bridge reports this explicitly.
- Timeout, connection reset after write, unparseable body, bridge disconnect after `SENT` → **UNKNOWN**.

## 7. Fiscal transaction state machine & reliability

```mermaid
stateDiagram-v2
  [*] --> CREATED : validated, payload built & signed, idempotencyKey reserved
  CREATED --> DISPATCHED : device queue free; sent to bridge
  CREATED --> FAILED : validation / config error
  DISPATCHED --> SENT : bridge ack "posting to device"
  DISPATCHED --> FAILED : bridge reports not delivered to device
  DISPATCHED --> UNKNOWN : bridge lost before ack (ack timeout)
  SENT --> SUCCEEDED : code 0
  SENT --> FAILED : code ≠ 0
  SENT --> UNKNOWN : timeout / reset / bad body
  UNKNOWN --> RECONCILING : automatic probe or user action
  RECONCILING --> SUCCEEDED : evidence found (x_report delta + check_copy)
  RECONCILING --> FAILED : evidence of no receipt
  RECONCILING --> MANUAL_REVIEW : inconclusive
  MANUAL_REVIEW --> SUCCEEDED : supervisor enters fiscalID (verified by /check_copy)
  MANUAL_REVIEW --> FAILED : supervisor + second approver confirm no receipt
  SUCCEEDED --> [*]
  FAILED --> [*]
```

Rules:
1. **Idempotency key** per business intent: `sale:{saleId}:fiscalize`, `sale:{returnId}:refund`, `cash:{cashTxId}`, `shift:{shiftId}:close`, … unique per company. A second request with the same key returns the existing transaction — it never creates a second receipt.
2. **Single flight per device** (partial unique index, [03 §5.4](03-data-model.md#54-concurrency)). Commands for a device are strictly sequential.
3. **No automatic retry** of side-effecting operations. Read-only probes (`/check_shift`, `/x_report`, `/check_copy`, `/get_info`) may retry with bounded backoff.
4. **UNKNOWN locks the device** (`FiscalDevice.isLocked = true`): POS shows "Fiscal status unclear — reconciliation required"; no new side-effecting command is accepted (HTTP 423) until resolution.
5. **Reconciliation procedure** (because v4.1 offers no lookup-by-docNumber ⚠):
   a. Before each side-effecting sale/refund, the adapter keeps the last known `x_report` counters for the shift (refreshed at shift open and after each reconciliation; cheap to compute locally afterwards because we know every successful sale).
   b. On UNKNOWN: run `/x_report` (read-only) → compare `saleCount`/`saleSum` (or `moneyBack*` for refunds) with expected counters.
   c. Delta = 0 → receipt not created → FAILED (user may submit again → new transaction).
   d. Delta = exactly this document's count and amount → likely created → MANUAL_REVIEW pre-filled "probably succeeded": cashier reads fiscal ID from the printed receipt (or device UI), system verifies via `/check_copy` (items and amounts must match) → SUCCEEDED.
   e. Anything else → MANUAL_REVIEW with supervisor + second approver (`fiscal.reconcile.approve`). Every step is an append-only `FiscalTransactionEvent`.
6. **Sale posting** occurs only on SUCCEEDED, in one DB transaction: receipt row + sale `COMPLETED` + stock movements + payments + cash transactions + journal entry + audit log + outbox event.
7. Timeouts are per operation and configurable (defaults: ack 5 s; `/sale` 60 s, longer when card payment drives a bank terminal; reports 120 s). ⚠ actual device timings to be measured.
8. Logs/metadata: `requestJson` stored **without** MerchantID/sign/pincode; card number masked to first-6/last-4 before persistence.

## 8. Local Fiscal Bridge

### 8.1 Responsibilities
- Run as a service on a PC (or mini-PC) in the branch LAN (⚠ supported OS / whether it may run on the SmartOne device itself — ask AZ Smart). Initial targets: Windows 10/11 service and Debian/Ubuntu systemd.
- Hold an outbound **WSS** connection to `wss://{cloud}/bridge/v1` (TLS 1.2+, cert pinning to our CA optional).
- Serve one or more devices configured from the cloud (host:port). Discovery: manual IP entry + "test connection" (`/check_shift`); optional LAN scan for port 8008 later.
- Execute commands **verbatim**: POST the pre-built body to `http://{device}:{port}/{endpoint}`; it does not build or alter payloads.
- Enforce an endpoint allow-list (the 19 documented paths) and only to configured device addresses (no SSRF to arbitrary LAN hosts).
- Keep a local append-only journal (SQLite, WAL) of `commandId, endpoint, requestHash, state, http status, response body, timestamps` with 30-day retention — used to answer "what happened to command X?" after reconnect. No MerchantID is stored on the bridge (body already signed).
- Report health: connectivity, device reachability, app version (if obtainable), clock skew, queue state.
- Auto-update via signed releases (manual approval flag per company).

### 8.2 Enrollment & authentication
1. Admin creates a bridge in the ERP → one-time enrollment code (10 min TTL, hashed in DB).
2. Installer runs `fiscal-bridge enroll --code XXXX`; the agent generates an **Ed25519 keypair**, sends public key + code; cloud stores the public key, status → ACTIVE.
3. Each connection: server sends nonce → bridge signs `nonce|bridgeId|timestamp` → server verifies → session. Revocation in the UI immediately drops the socket and rejects reconnects.

### 8.3 Protocol (`packages/bridge-protocol`, versioned, Zod-validated)
```jsonc
// cloud → bridge
{ "type": "command", "v": 1, "commandId": "<fiscalTransactionId>", "deviceId": "...",
  "endpoint": "/sale", "body": "data=...&sign=...", "timeoutMs": 60000, "sideEffecting": true }
// bridge → cloud
{ "type": "ack",     "commandId": "...", "stage": "SENDING" }          // → SENT
{ "type": "result",  "commandId": "...", "outcome": "HTTP_RESPONSE", "status": 200, "body": "{...}", "durationMs": 1830 }
{ "type": "result",  "commandId": "...", "outcome": "NOT_SENT", "reason": "ECONNREFUSED" } // → FAILED
{ "type": "result",  "commandId": "...", "outcome": "UNKNOWN", "reason": "TIMEOUT_AFTER_WRITE" } // → UNKNOWN
{ "type": "journal_query_response", "commandId": "...", "entry": {...} } // reconnect recovery
{ "type": "heartbeat", "devices": [{ "deviceId": "...", "reachable": true, "latencyMs": 12 }] }
```
- Results are re-sent until the cloud acknowledges them (`result_ack`), so a result produced while disconnected is delivered after reconnect. The cloud treats duplicate results idempotently.
- If the cloud loses the socket after `DISPATCHED`, on reconnect it first asks for the bridge journal entry for in-flight commands before declaring UNKNOWN.
- The bridge never resends a side-effecting command on its own.

### 8.4 Offline
Offline fiscalization is **not implemented** in the MVP. If the cloud or bridge is offline, POS shows a blocking fiscal-offline state. A procedure will be designed only after AZ Smart confirms what SmartOne supports (e.g. operating the cashbox in standalone mode and later importing receipts).

## 9. Test strategy for the fiscal module
- **Unit**: signer golden vector (PDF §4), converters (property tests: Σ lines = total in qəpik), payload builder per endpoint snapshot tests, error/classification table, state-machine transitions (all illegal transitions rejected).
- **Contract (staging only)**: suite against `5.134.48.45:10155` — sale, refund, rollback, shift open/check/close, x_report, deposit/withdraw, check_copy, reprint, correct_period+rollback_correction, dates_report, control_tape, get_info. Run manually / nightly on staging, never in PR CI against production devices.
- **Integration**: `FakeSmartOneServer` (records requests, scripted responses, injectable timeouts/resets) behind a real bridge process → reconciliation scenarios (timeout after success, timeout before success, bridge crash mid-command).
- **E2E**: POS checkout → fiscalization (fake) → stock/payment/journal posted; UNKNOWN → register locked → reconcile → unlocked.
