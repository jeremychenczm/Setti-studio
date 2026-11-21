import type { HTMLAttributes } from "react";
import { cx } from "./cx";

export const Card = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div className={cx("rounded-ui border border-line bg-surface", className)} {...props} />
);
