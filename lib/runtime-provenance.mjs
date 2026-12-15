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
