// Starting the user's browser for `toilet open`, without a shell in the way.

/** Only an http(s) URL on the server we talk to is ever handed to a browser. */
export function checkOpenUrl(url: string, serverUrl: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`the server sent a link that isn't a URL: ${url}`);
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.origin !== new URL(serverUrl).origin) {
    throw new Error(`refusing to open ${url}: not an http(s) link on ${new URL(serverUrl).origin}`);
  }
  return u.href;
}

/**
 * Splits a command line into words like a POSIX shell, without running one:
 * whitespace separates; '…' is literal; "…" and bare words honour backslash
 * escapes. No expansion of any kind.
 */
export function splitShellWords(s: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new Error("unterminated ' in TOILET_BROWSER");
      word += s.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (c === '"') {
      inWord = true;
      for (i++; ; i++) {
        if (i >= s.length) throw new Error('unterminated " in TOILET_BROWSER');
        const d = s[i]!;
        if (d === '"') break;
        if (d === "\\" && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1]!)) word += s[++i];
        else word += d;
      }
    } else if (c === "\\") {
      if (i + 1 < s.length) word += s[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** The argv that opens `url`: $TOILET_BROWSER (split, URL appended), else the platform's opener. */
export function browserCommand(url: string, platform: string, override?: string): string[] {
  if (override?.trim()) return [...splitShellWords(override), url];
  // Not `cmd /c start`: cmd would interpret &, ^ and | in the URL.
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return [platform === "darwin" ? "open" : "xdg-open", url];
}

/** False if it couldn't. */
export async function launchBrowser(url: string, override?: string): Promise<boolean> {
  try {
    const p = Bun.spawn(browserCommand(url, process.platform, override), { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
    return (await p.exited) === 0;
  } catch {
    return false;
  }
}
