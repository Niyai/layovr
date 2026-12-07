// Makes a self-signed HTTPS certificate for the local web server, so phones on the
// same Wi-Fi can use the camera (browsers only allow it on https:// or localhost).
// Covers localhost and this computer's current network addresses; re-run when they change.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

const dir = new URL("../.certs/", import.meta.url).pathname;
const ips = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n && n.family === "IPv4" && !n.internal)
  .map((n) => n.address);
const names = ["DNS:localhost", "IP:127.0.0.1", ...ips.map((ip) => `IP:${ip}`)].join(",");

mkdirSync(dir, { recursive: true });
const stamp = `${dir}names.txt`;
if (existsSync(`${dir}cert.pem`) && existsSync(stamp) && readFileSync(stamp, "utf8") === names) {
  console.log(`[https] certificate ready for ${names}`);
} else {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "825",
    "-keyout", `${dir}key.pem`, "-out", `${dir}cert.pem`,
    "-subj", "/CN=Layovr local dev", "-addext", `subjectAltName=${names}`,
  ], { stdio: "ignore" });
  writeFileSync(stamp, names);
  console.log(`[https] made a certificate for ${names}`);
}
for (const ip of ips) console.log(`[https] on your phone: https://${ip}:8080 (accept the warning once)`);
