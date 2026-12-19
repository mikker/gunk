import { expect, test } from "bun:test";
import { isDocumentNavigation } from "./open";

const req = (headers: Record<string, string>, method = "GET") => new Request("https://gunk.test/c/x/", { method, headers });

test("a page load is a document navigation", () => {
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "document", Accept: "text/html" }))).toBe(true);
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "document" }))).toBe(true);
  // A browser without Fetch Metadata (older Safari): a GET that accepts HTML.
  expect(isDocumentNavigation(req({ Accept: "text/html,application/xhtml+xml,*/*;q=0.8" }))).toBe(true);
});

test("frames, fetches, subresources, other methods and plain clients are not", () => {
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "iframe", Accept: "text/html" }))).toBe(false);
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "empty", Accept: "text/html" }))).toBe(false);
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "image" }))).toBe(false);
  expect(isDocumentNavigation(req({ Accept: "*/*" }))).toBe(false);
  expect(isDocumentNavigation(req({}))).toBe(false);
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "document" }, "HEAD"))).toBe(false);
  expect(isDocumentNavigation(req({ "Sec-Fetch-Dest": "document" }, "POST"))).toBe(false);
});
