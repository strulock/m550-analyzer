// The Worker's configuration for the deploy job, from the environment: the
// same shape as wrangler.example.jsonc, with the values that would name the
// account or its domain kept in the job's secrets (GitHub masks them in the
// public logs) rather than in the repository.
//   node deploy-config.mjs > ci.wrangler.json
const need = (name) => {
  const v = (process.env[name] || "").trim();
  if (!v) throw new Error(`${name} is not set`);
  return v;
};

const config = {
  name: "n63read-cloud",
  account_id: need("CLOUDFLARE_ACCOUNT_ID"),
  main: "src/worker.js",
  compatibility_date: "2026-10-01",
  workers_dev: false,
  routes: [{ pattern: need("WORKER_HOSTNAME"), custom_domain: true }],
  r2_buckets: [{ binding: "FILES", bucket_name: "n63read-logs" }],
  d1_databases: [{ binding: "DB", database_name: "n63read", database_id: need("D1_DATABASE_ID") }],
  version_metadata: { binding: "CF_VERSION_METADATA" },
  vars: {
    TIME_ZONE: "America/Chicago",
    FIRMWARE_PUBLISHERS: need("FIRMWARE_PUBLISHERS"),
    CI_CLIENTS: need("CI_CLIENTS"),
  },
  observability: { enabled: true },
};

process.stdout.write(JSON.stringify(config, null, 2) + "\n");
