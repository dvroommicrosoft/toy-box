// Local stand-in for the private motion-plus package (no registry token available here).
import { createElement, createContext, useContext, useState, Fragment } from "react";
export function Typewriter({ children }) {
  return createElement(Fragment, null, children);
}
const Ctx = createContext({
  currentPage: 0,
  totalPages: 1,
  nextPage() {},
  prevPage() {},
  isNextActive: false,
  isPrevActive: false,
});
export function useCarousel() {
  return useContext(Ctx);
}
export function Carousel({ items = [], children, className, ...rest }) {
  const [page, setPage] = useState(0);
  const total = items.length;
  const value = {
    currentPage: page,
    totalPages: total,
    nextPage: () => setPage((p) => Math.min(total - 1, p + 1)),
    prevPage: () => setPage((p) => Math.max(0, p - 1)),
    isNextActive: page < total - 1,
    isPrevActive: page > 0,
  };
  return createElement(
    Ctx.Provider,
    { value },
    createElement("div", { className, "aria-label": rest["aria-label"] }, items[page], children),
  );
}
