import { expect, test } from "bun:test";
import { browserCommand, checkOpenUrl, splitShellWords } from "./browser";

test("checkOpenUrl only allows http(s) on the server's origin", () => {
  const base = "https://gunk.work";
  expect(checkOpenUrl("https://gunk.work/c/abc/", base)).toBe("https://gunk.work/c/abc/");
  expect(() => checkOpenUrl("https://evil.test/c/abc/", base)).toThrow("refusing");
  expect(() => checkOpenUrl("http://gunk.work/c/abc/", base)).toThrow("refusing");
  expect(() => checkOpenUrl("file:///etc/passwd", base)).toThrow("refusing");
  expect(() => checkOpenUrl("javascript:alert(1)", base)).toThrow("refusing");
  expect(() => checkOpenUrl("not a url", base)).toThrow("isn't a URL");
});

test("splitShellWords", () => {
  expect(splitShellWords("firefox")).toEqual(["firefox"]);
  expect(splitShellWords("  open -a 'Google Chrome'  ")).toEqual(["open", "-a", "Google Chrome"]);
  expect(splitShellWords('"/Applications/My Browser.app/x" --new-window')).toEqual(["/Applications/My Browser.app/x", "--new-window"]);
  expect(splitShellWords("a\\ b c\"d e\"f ''")).toEqual(["a b", "cd ef", ""]);
  expect(splitShellWords("echo $HOME;rm -rf `x` | y")).toEqual(["echo", "$HOME;rm", "-rf", "`x`", "|", "y"]);
  expect(() => splitShellWords("'open")).toThrow("unterminated");
});

test("browserCommand never goes through a shell or cmd", () => {
  const url = "https://gunk.work/c/a&b^c|d/";
  expect(browserCommand(url, "win32")).toEqual(["rundll32", "url.dll,FileProtocolHandler", url]);
  expect(browserCommand(url, "darwin")).toEqual(["open", url]);
  expect(browserCommand(url, "linux")).toEqual(["xdg-open", url]);
  expect(browserCommand(url, "linux", "open -a 'Google Chrome'")).toEqual(["open", "-a", "Google Chrome", url]);
  expect(browserCommand(url, "linux", "  ")).toEqual(["xdg-open", url]);
});
