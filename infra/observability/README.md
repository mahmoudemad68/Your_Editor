# Observability

US-608. Self-hosted OpenTelemetry, Prometheus, Tempo and Grafana, by Owner decision of 2026-12-29. No hosted service receives data. This also replaces the hosted error tracker that the roadmap named: exceptions are recorded on spans, counted per service and job type, and watched by alert rules.

The stack is off by default. Without the settings below, the services open no metrics port and make no telemetry request.

## Start

```bash
infra/observability/prepare-secrets.sh   # once: writes the Grafana password to .local/observability
export OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318 OTEL_EXPORTER_PROMETHEUS_PORT=9464
docker compose --profile observability up -d
```

Keep the two settings in `.env`, or the next plain `docker compose up` turns telemetry off again. Grafana is at `http://127.0.0.1:3300`, user `admin`, password in `.local/observability/grafana-admin-password`. It listens on the loopback address only; from another machine, use an SSH tunnel. Grafana stores the password at its first start. Changing the file later does not change it: run `grafana cli admin reset-admin-password` in the container.

GPU metrics need the NVIDIA runtime and a second profile: `--profile observability --profile observability-gpu`.

## Settings of every service

| Variable                                         | Default                           | Meaning                                                                                        |
| ------------------------------------------------ | --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                    | Empty: no traces                  | Base URL of an OTLP/HTTP receiver                                                              |
| `OTEL_EXPORTER_PROMETHEUS_PORT`                  | Empty: no metrics                 | Port of the metrics endpoint                                                                   |
| `OTEL_EXPORTER_PROMETHEUS_HOST`                  | `127.0.0.1`; `0.0.0.0` in Compose | Address of the metrics endpoint. It has no authentication, so never publish it                 |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Every trace                       | For example `parentbased_traceidratio` and `0.1`                                               |
| `OTEL_SERVICE_NAME`, `OTEL_SDK_DISABLED`         | The service name, `false`         | Standard meaning                                                                               |
| `EDITAGENT_TRUST_TRACEPARENT`                    | `false`                           | API only. Leave it off; see [trace context of jobs](../../docs/contracts/job-trace-context.md) |

## What is where

| Path                                              | Content                                                              |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| `prometheus.yml`                                  | Scrape targets. Data is kept for 15 days or 4 GB                     |
| `tempo.yaml`                                      | Trace storage on a local volume, kept for 7 days, with ingest limits |
| `grafana/provisioning`                            | Data sources, dashboard folder and alert rules                       |
| `grafana/dashboards`                              | "EditAgent overview" and "EditAgent errors", last 24 hours           |
| `prometheus`, `tempo`, `grafana`, `dcgm-exporter` | Dockerfiles that pin the upstream image by version and digest        |

Grafana reads all of it from these files. Its UI cannot save changes to them: edit the file and restart Grafana.

## Reading the numbers

- **Tokens and cost** come from the receipts of model calls. They are zero until a planner is configured. Cost is the upper estimate that the run ledger reserves from the price list, not an invoice.
- **Queue depth** is read from PostgreSQL by every API replica, so the panels take the maximum and do not add them up.
- **Job duration** covers one attempt in the worker, without the wait in the queue.
- **GPU** panels stay empty without the GPU profile.
- `increase()` misses the first event of a new series. The queries therefore use the value itself while a series is younger than the selected range. After a restart in that time a total can be slightly low.

## Alerts

| Rule                           | Fires when                                                        |
| ------------------------------ | ----------------------------------------------------------------- |
| Errors reported by a service   | At least 5 errors of one source and job type in 10 minutes        |
| Jobs failed for good           | At least 3 jobs of one type used their last attempt in 15 minutes |
| Queue is stuck                 | A job has waited for more than 15 minutes                         |
| Job runs too long              | A job has run for more than an hour                               |
| API answers with server errors | More than 5% of the requests got a 5xx status for 5 minutes       |
| Service is not reporting       | A service has not answered the scrape for 5 minutes               |

Alerts show in Grafana. **Nobody is notified yet:** no contact point is configured, because the receiver is an Owner decision.

## Access

| Network                                               | Internal | Members of this stack                                   |
| ----------------------------------------------------- | -------- | ------------------------------------------------------- |
| `render_control`, `media_control`, `analysis_control` | Yes      | Prometheus and Tempo, next to one kind of worker each   |
| `app_telemetry`                                       | Yes      | Prometheus and Tempo, next to API, web and agent worker |
| `telemetry`                                           | Yes      | Prometheus, Tempo, Grafana and the GPU exporter         |
| `grafana_access`                                      | **No**   | Grafana only                                            |

`grafana_access` is a deliberate exception: Docker cannot publish a port of an internal network, and Grafana needs its loopback port. Through that bridge the Grafana container has a route to the internet. Its update checks, reports, news, plugin installation and external snapshots are switched off, and no other service may join the bridge. `tests/architecture/observability.test.mjs` checks this table.

Prometheus and Tempo have no login. They publish no port, but every service that exports telemetry can reach them over its own network, as it reaches Redis. A compromised worker could read metrics and trace identifiers and send false ones. No secret, content or user data is in them. See [worker isolation](../../docs/security/worker-isolation.md).
