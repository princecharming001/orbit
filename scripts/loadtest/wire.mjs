/**
 * The distance between Orbit's functions and its database. A student's function runs near them (us-east-1, say) and the
 * database in us-west-2, so every round trip takes about 60 ms; on one computer it takes none. This passes bytes along
 * unchanged, each held back LT_ONE_WAY_MS (30) in each direction.
 *   node wire.mjs <listen port> <target port> [more pairs]
 */
import net from "node:net";

const ms = Number(process.env.LT_ONE_WAY_MS ?? 30);
const late = (from, to) => {
  from.on("data", (b) => setTimeout(() => to.writable && to.write(b), ms));
  from.on("end", () => setTimeout(() => to.end(), ms));
  from.on("error", () => to.destroy());
  from.on("close", () => setTimeout(() => to.destroy(), ms));
};
const ports = process.argv.slice(2).map(Number);
for (let i = 0; i < ports.length; i += 2)
  net
    .createServer({ noDelay: true }, (a) => {
      const b = net.connect({
        port: ports[i + 1],
        host: "127.0.0.1",
        noDelay: true,
      });
      late(a, b);
      late(b, a);
    })
    .listen({ port: ports[i], host: "127.0.0.1", backlog: 2000 });
