import type { SVGProps } from "react";

export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="40 38 48 52" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M40 90V38H52V41.22A24 24 0 0 1 88 62V90H76V62A12 12 0 0 0 52 62V90Z"
        fill="currentColor"
      />
    </svg>
  );
}
