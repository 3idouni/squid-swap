import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Defaults: no incremental cache. Every page here is client-rendered from a
// small static shell, so there is nothing worth caching on the server yet.
export default defineCloudflareConfig();
