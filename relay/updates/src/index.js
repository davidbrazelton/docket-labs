// updates.docket.center (#1438) as a Cloudflare Worker: the signed update files from the R2 bucket UPDATES, which
// .github/workflows/updates.yml and publish.yml fill. The rules are in ../paths.mjs; README.md says how it is set up.
import { answer } from '../paths.mjs';

export default {
  async fetch(request, env) {
    return answer(request, env, async (key) => {
      const obj = await env.UPDATES.get(key);
      return obj && { body: obj.body, size: obj.size };
    });
  },
};
