import { useState, useCallback } from "react";

export interface UseDialogReturn {
  title?: string;
  description?: string;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  props: {
    open: boolean;
    onClose: () => void;
  };
}

export interface UseDialogReturnWithData<T> extends Omit<UseDialogReturn, "open"> {
  data: T | undefined;
  open: (data?: T) => void;
}

export function useDialogWithData<T>(): UseDialogReturnWithData<T> {
  const [isOpen, setIsOpen] = useState(false);
  const [activeData, setActiveData] = useState<T | undefined>(undefined);

  const open = useCallback((data?: T) => {
    setIsOpen(true);
    setActiveData(data);
  }, []);
  const close = useCallback(() => {
    setIsOpen(false);
    setActiveData(undefined);
  }, []);

  return {
    isOpen,
    open,
    close,
    data: activeData,
    // For compatibility with shadcn Dialog
    props: {
      open: isOpen,
      onClose: close,
    },
  };
}
