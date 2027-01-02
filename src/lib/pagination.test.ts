// @ts-nocheck
import { describe, expect, test } from "bun:test";
import { DEFAULT_PAGE_SIZE, fetchAllPages, paginateArray } from "./pagination";

// Hand reference: 2500 rows, pageSize 1000 -> pages of 1000, 1000, 500.
// Offsets requested: 0, 1000, 2000. Exactly 3 calls, all 2500 rows in order.
function fakeBackend(total) {
  const calls = [];
  const fetchPage = async (offset, limit) => {
    calls.push([offset, limit]);
    const data = [];
    for (let i = offset; i < Math.min(offset + limit, total); i++) data.push(i);
    return { data, error: null };
  };
  return { calls, fetchPage };
}

describe("fetchAllPages", () => {
  test("drains until a short page: 2500 rows in 3 pages", async () => {
    const { calls, fetchPage } = fakeBackend(2500);
    const rows = await fetchAllPages(fetchPage, 1000);
    expect(rows.length).toBe(2500);
    expect(rows[0]).toBe(0);
    expect(rows[2499]).toBe(2499);
    expect(calls).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 1000],
    ]);
  });

  test("exact multiple of pageSize needs one extra empty page", async () => {
    const { calls, fetchPage } = fakeBackend(2000);
    const rows = await fetchAllPages(fetchPage, 1000);
    expect(rows.length).toBe(2000);
    expect(calls.length).toBe(3); // 1000 + 1000 + 0
  });

  test("empty table: single call, empty result", async () => {
    const { calls, fetchPage } = fakeBackend(0);
    expect(await fetchAllPages(fetchPage)).toEqual([]);
    expect(calls).toEqual([[0, DEFAULT_PAGE_SIZE]]);
  });

  test("default pageSize is 1000", async () => {
    const { calls, fetchPage } = fakeBackend(1500);
    const rows = await fetchAllPages(fetchPage);
    expect(rows.length).toBe(1500);
    expect(calls).toEqual([
      [0, 1000],
      [1000, 1000],
    ]);
  });

  test("data:null with no error is an empty final page", async () => {
    const rows = await fetchAllPages(async () => ({ data: null, error: null }), 10);
    expect(rows).toEqual([]);
  });

  test("throws on first-page error, returns nothing partial", async () => {
    const fetchPage = async () => ({ data: null, error: { message: "boom" } });
    await expect(fetchAllPages(fetchPage, 10)).rejects.toThrow("boom");
  });

  test("throws on a later-page error instead of returning truncated data", async () => {
    let n = 0;
    const fetchPage = async () => {
      n++;
      if (n === 1) return { data: [1, 2], error: null };
      return { data: null, error: new Error("page2 failed") };
    };
    await expect(fetchAllPages(fetchPage, 2)).rejects.toThrow("page2 failed");
  });

  test("infinite-loop guard: always-full page eventually throws", async () => {
    let calls = 0;
    const fetchPage = async () => {
      calls++;
      return { data: [1], error: null }; // ignores offset, always full (size 1)
    };
    await expect(fetchAllPages(fetchPage, 1)).rejects.toThrow(/infinite loop/);
    expect(calls).toBe(10_000);
  });

  test("rejects non-positive / non-integer pageSize without calling backend", async () => {
    let called = false;
    const fetchPage = async () => {
      called = true;
      return { data: [], error: null };
    };
    await expect(fetchAllPages(fetchPage, 0)).rejects.toThrow(/pageSize/);
    await expect(fetchAllPages(fetchPage, -5)).rejects.toThrow(/pageSize/);
    await expect(fetchAllPages(fetchPage, 2.5)).rejects.toThrow(/pageSize/);
    expect(called).toBe(false);
  });

  test("page larger than requested: offset advances by rows received", async () => {
    const offsets = [];
    const fetchPage = async (offset) => {
      offsets.push(offset);
      if (offset === 0) return { data: [1, 2, 3], error: null }; // asked 2, got 3
      return { data: [4], error: null };
    };
    expect(await fetchAllPages(fetchPage, 2)).toEqual([1, 2, 3, 4]);
    expect(offsets).toEqual([0, 3]);
  });
});

describe("paginateArray", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1); // 1..25

  test("middle page: page 2 of 10-per-page is 11..20", () => {
    const p = paginateArray(items, 2, 10);
    expect(p.items).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(p.page).toBe(2);
    expect(p.totalPages).toBe(3);
    expect(p.totalItems).toBe(25);
    expect(p.hasPrev).toBe(true);
    expect(p.hasNext).toBe(true);
    expect(p.startIndex).toBe(10);
    expect(p.endIndex).toBe(20);
  });

  test("last page is short: 21..25, no next", () => {
    const p = paginateArray(items, 3, 10);
    expect(p.items).toEqual([21, 22, 23, 24, 25]);
    expect(p.hasNext).toBe(false);
    expect(p.endIndex).toBe(25);
  });

  test("page past the end clamps to last page (no empty UI page)", () => {
    const p = paginateArray(items, 99, 10);
    expect(p.page).toBe(3);
    expect(p.items).toEqual([21, 22, 23, 24, 25]);
  });

  test("page below 1 clamps to first page", () => {
    for (const bad of [0, -3]) {
      const p = paginateArray(items, bad, 10);
      expect(p.page).toBe(1);
      expect(p.items[0]).toBe(1);
      expect(p.hasPrev).toBe(false);
    }
  });

  test("empty array: one page, no items, no prev/next", () => {
    const p = paginateArray([], 1, 10);
    expect(p.items).toEqual([]);
    expect(p.totalPages).toBe(1);
    expect(p.page).toBe(1);
    expect(p.hasPrev).toBe(false);
    expect(p.hasNext).toBe(false);
    expect(p.startIndex).toBe(0);
    expect(p.endIndex).toBe(0);
  });

  test("invalid pageSize falls back to 20", () => {
    const p = paginateArray(items, 1, 0);
    expect(p.pageSize).toBe(20);
    expect(p.items.length).toBe(20);
    expect(p.totalPages).toBe(2);
  });

  test("does not mutate the input array", () => {
    const copy = [...items];
    paginateArray(items, 2, 10);
    expect(items).toEqual(copy);
  });
});
