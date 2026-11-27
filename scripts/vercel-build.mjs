import { execSync } from "node:child_process";

function run(command) {
  console.log(`[vercel-build] Running: ${command}`);
  execSync(command, { stdio: "inherit" });
}

run("npx prisma generate");

const dbUrl = (process.env.DIRECT_URL || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || "").trim();
if (process.env.VERCEL && dbUrl) {
  try {
    run("npx prisma migrate deploy");
  } catch (error) {
    console.warn("[vercel-build] Warning: prisma migrate deploy encountered an error during build:", error instanceof Error ? error.message : String(error));
  }
}

run("npx next build");
