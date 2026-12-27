"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { useMobileNavBarHidden } from "@/components/blocks/mobile/mobile-nav-context";
import { isDesktopViewport } from "@/hooks/browser/use-mobile";

export function usePicker() {
  const [mobile] = useState(() => !isDesktopViewport());
  useMobileNavBarHidden(mobile);
  return mobile
    ? { mobile, Root: Drawer, Content: DrawerContent, Title: DrawerTitle, Description: DrawerDescription }
    : { mobile, Root: Dialog, Content: DialogContent, Title: DialogTitle, Description: DialogDescription };
}
