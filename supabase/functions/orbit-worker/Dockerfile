# The always-on worker (docs/plan/51-always-on-worker.md): the worker's bundle run by Deno as a process that stays up.
# Build from the repository root:  docker build -f supabase/functions/orbit-worker/Dockerfile .
FROM denoland/deno:2.9.5
WORKDIR /app
COPY supabase/functions/orbit-worker/dist/box.js ./box.js
# the npm packages the bundle names, fetched once at build so a start needs no network for them
RUN deno cache box.js
USER deno
CMD ["run", "--allow-all", "--cached-only", "box.js"]
