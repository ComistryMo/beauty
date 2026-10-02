import { useRef, useState } from "react";

/** Keep a mutable service instance without constructing throwaway copies on every render. */
export function useInstance<T>(create: () => T) {
  const [instance] = useState(create);
  return useRef(instance);
}
