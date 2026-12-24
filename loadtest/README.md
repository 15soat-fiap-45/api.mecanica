# Load test

k6 test of the API running locally (Docker Compose), with reads and about 7% writes.

```bash
ADMIN_PASSWORD='manager-password' ./loadtest/run.sh            # all levels
ADMIN_PASSWORD='manager-password' ./loadtest/run.sh 100 1000   # some levels
```

To repeat the run below, also set `RAMP=30s HOLD=2m` (the defaults are `1m` and `3m`).

It needs `k6`, `python3` and Docker. It **writes test data** to the target database and does not delete it.
"N users" means each user sends one request every 10 s (`THINK_TIME`).
Login and public order tracking are not tested because of their rate limits.

## Results (2026-12-23)

Environment: AMD Ryzen 5 7600X (12 threads), API, PostgreSQL 17 and k6 2.4.0 on the same machine.
30 s ramp-up, 2 min hold, 30 s ramp-down. Pass: errors < 1%, p95 < 500 ms, p99 < 1 s, no dropped requests.

| Users   | Target req/s | Requests sent | p95     | p99     | Errors | Dropped   | Result |
| ------- | ------------ | ------------- | ------- | ------- | ------ | --------- | ------ |
| 100     | 10           | 1,515         | 4.3 ms  | 8.8 ms  | 0%     | 0         | Pass   |
| 1,000   | 100          | 15,014        | 16.2 ms | 18.0 ms | 0%     | 0         | Pass   |
| 10,000  | 1,000        | 150,014       | 13.1 ms | 17.1 ms | 0.001% | 0         | Pass   |
| 100,000 | 10,000       | 139,379       | 10 s    | 10 s    | 8.9%   | 1,360,635 | Fail   |

At 100,000 users latency hit the 10 s request timeout and 95% of order creations failed.

### CPU and RAM during the 2 min hold

CPU is percent of one thread (the machine has 1200%). Values are average / peak.

| Users   | API CPU    | API RAM (MiB) | PostgreSQL CPU | PostgreSQL RAM (MiB) | k6 CPU    | k6 RAM (MiB)  |
| ------- | ---------- | ------------- | -------------- | -------------------- | --------- | ------------- |
| 100     | 1% / 2%    | 78 / 81       | 1% / 1%        | 35 / 36              | 1% / 1%   | 53 / 54       |
| 1,000   | 11% / 18%  | 112 / 115     | 46% / 64%      | 46 / 48              | 3% / 4%   | 112 / 113     |
| 10,000  | 58% / 66%  | 191 / 206     | 263% / 492%    | 59 / 67              | 21% / 31% | 690 / 707     |
| 100,000 | 79% / 113% | 759 / 780     | 752% / 847%    | 103 / 146            | 20% / 81% | 3,053 / 3,228 |

## Findings

1. **`GET /service-orders` gets slower as orders grow.** It runs a subquery on `order_status_history`
   for every order to sort by opening date, then counts all orders. With 16,161 orders, one idle
   `EXPLAIN ANALYZE` of the page query took 46 ms. It is 30% of the traffic.
   Fix: store `opened_at` on `orders` and index it.
2. **PostgreSQL is the main CPU consumer** (about 7.5 threads at the top level).
   The API also reached about one thread, which is close to the limit of a single Node process.
3. **The connection pool uses the `pg` default of 10.** It is a likely limit; not tested.
4. **Stock entry conflicts return 500.** Sampled server errors were optimistic locking failures,
   which should be a 409 or be retried.
5. **`GET /stock/parts` is not paginated.**

## Limits of these numbers

- The database was not reset and grew from a few hundred to 16,161 orders. Levels ran in the order
  100, 10,000, 1,000, 100,000, so they did not see the same data volume.
- Latency and errors cover the whole run, including ramps. CPU and RAM cover the hold only.
- One run per level, with the load generator sharing the machine.
- PostgreSQL RAM is what `docker stats` reports, which excludes reclaimable file cache.
