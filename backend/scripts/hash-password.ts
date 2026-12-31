import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { hashPassword } from "../src/auth.js";

async function main(): Promise<void> {
  const rl = readline.createInterface({ input, output });
  try {
    const username = (await rl.question("Username (for .env reference): ")).trim();
    if (!username) {
      console.error("Error: Username cannot be empty.");
      process.exit(1);
    }

    const password = await rl.question("Password: ");
    const confirm = await rl.question("Confirm password: ");

    if (!password) {
      console.error("Error: Password cannot be empty.");
      process.exit(1);
    }
    if (password !== confirm) {
      console.error("Error: Passwords do not match.");
      process.exit(1);
    }

    const hash = hashPassword(password);
    console.log("\nAdd these lines to your .env file (never commit .env to git):");
    console.log(`USERx_USERNAME=${username}`);
    console.log(`USERx_PASSWORD_HASH=${hash}`);
  } finally {
    rl.close();
  }
}

void main();
