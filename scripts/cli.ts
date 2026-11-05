import { randomBytes } from "node:crypto";
import { closeDb } from "../src/db";
import { adminResetPassword, adminUnlock } from "../src/server/services/auth";

const [cmd, email] = process.argv.slice(2);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
  switch (cmd) {
    case "unlock": {
      if (!email) return usage();
      await adminUnlock(email);
      console.log(`Cleared failed login attempts for ${email}.`);
      break;
    }
    case "reset-password": {
      if (!email) return usage();
      const pw = randomBytes(15).toString("base64url");
      await adminResetPassword(email, pw);
      console.log(`New password for ${email}: ${pw}`);
      console.log("All sessions revoked and lockout cleared. Change it after signing in.");
      break;
    }
    default:
      return usage();
  }
}

function usage() {
  console.error("Usage: pnpm cli <unlock|reset-password> <email>");
  process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
