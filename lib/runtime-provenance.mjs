import { createHash } from 'node:crypto';
const buildSha = /^[a-f0-9]{40}$/;
const imageDigest = /^sha256:[a-f0-9]{64}$/;
const releaseId = /^[a-f0-9]{64}$/;

export const isDataRelease = value => typeof value === 'string' && releaseId.test(value);

export function runtimeBuild(env) {
  const sha = env.MEZOL_IMAGE_REVISION || env.RENDER_GIT_COMMIT;
  const digest = env.MEZOL_RUNNING_IMAGE_DIGEST;
  return {
    ...(typeof sha === 'string' && buildSha.test(sha) && { build_sha: sha }),
    ...(typeof digest === 'string' && imageDigest.test(digest) && { image_digest: digest }),
  };
}

export function dataRelease(release) {
  return isDataRelease(release) ? { data_release: release } : {};
}


// Publisher hashes compact, sorted schema-2 JSON before adding the shadow envelope.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export function matchesPartitionRelease(input, now, lifetime) {
  if (!Object.hasOwn(input, 'partition_provenance_v1')) return true;
  const proof = input.partition_provenance_v1;
  const rows = proof?.partitions;
  const checked = Date.parse(proof?.checked_at);
  if (proof?.schema_version !== 1 || !rows || typeof rows !== 'object' || Array.isArray(rows) ||
      typeof proof.checked_at !== 'string' || !Number.isFinite(checked) || checked > now + 900_000) return false;
  const source = JSON.stringify(canonical({ schema: 2, regions: input.regions }));
  if (createHash('sha256').update(source).digest('hex') !== proof.release_id) return false;
  for (const [key, descriptor] of Object.entries(input.regions)) {
    const row = rows[key];
    if (!descriptor || !row || row.archive_sha256 !== descriptor.sha256 ||
        row.generated_at !== descriptor.generated_at || row.source_published_at !== descriptor.price_baseline_at ||
        Date.parse(row.valid_until) !== Date.parse(descriptor.price_baseline_at) + lifetime ||
        Date.parse(row.generated_at) > checked) return false;
  }
  return Object.entries(rows).every(([key, row]) => Object.hasOwn(input.regions, key) ||
    (row?.archive_sha256 === null && row.generated_at === null && row.source_published_at === null &&
     row.valid_until === null && row.freshness === 'missing'));
}
