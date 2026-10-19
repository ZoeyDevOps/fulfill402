# Synthetic report fixture

The included CSV is generated sample data, not a customer dataset. It is distributed under the project's MIT license.

Columns: record_id, month, category, revenue_cents, cost_cents. Currency is a report convention (USD cents); it is unrelated to token atomic units used for payment.

The expected report contains report_version, dataset_version, dataset_sha256, record_count, revenue_cents, cost_cents, profit_cents, and a category-sorted list of category totals. Its exact canonical UTF-8 bytes use compact JSON, lexicographically sorted object keys, integer amounts, no timestamp, no order ID, and no trailing newline.

fixtures/expected-report.sha256 hashes the exact expected-report.json bytes. Delivery metadata such as created_at and attempt number stays outside the report.

The production generator must independently compute this result. The golden fixture is supplied for meaningful comparison, not as a replacement for implementing the computation.

