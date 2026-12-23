import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

export async function promptText(label: string, hidden = false) {
  if (!stdin.isTTY || !stdout.isTTY)
    throw new Error("Cần terminal tương tác để đăng nhập Web Console.");
  stdout.write(label);
  const rl = createInterface({
    input: stdin,
    output: hidden ? undefined : stdout,
    terminal: true,
  });
  try {
    const value = await rl.question("");
    return hidden ? value : value.trim();
  } finally {
    rl.close();
    if (hidden) stdout.write("\n");
  }
}

export async function promptTotp() {
  const code = await promptText("Mã Google Authenticator (6 chữ số): ", true);
  if (!/^[0-9]{6}$/.test(code)) throw new Error("Cần đúng 6 chữ số.");
  return code;
}
