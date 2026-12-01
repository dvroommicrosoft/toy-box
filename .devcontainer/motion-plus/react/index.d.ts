import type { ReactNode, CSSProperties } from "react";
export declare function Typewriter(props: {
  children?: ReactNode;
  speed?: string;
  replace?: string;
  cursorStyle?: CSSProperties;
}): ReactNode;
export declare function Carousel(props: {
  items: ReactNode[];
  className?: string;
  "aria-label"?: string;
  children?: ReactNode;
  [key: string]: unknown;
}): ReactNode;
export declare function useCarousel(): {
  currentPage: number;
  totalPages: number;
  nextPage: () => void;
  prevPage: () => void;
  isNextActive: boolean;
  isPrevActive: boolean;
};
