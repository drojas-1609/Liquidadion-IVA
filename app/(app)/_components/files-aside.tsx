"use client";

import { useEffect } from "react";
import { opensAside } from "@/lib/navigation/open-aside";

/** Sólo en la app instalada en iPhone o iPad (`navigator.standalone`); en el resto, los archivos se descargan como siempre. */
export function FilesAside() {
    useEffect(() => {
        if (!(navigator as { standalone?: boolean }).standalone) return;
        const onClick = (e: MouseEvent) => {
            const link = e.target instanceof Element ? e.target.closest("a") : null;
            if (link && opensAside(link.getAttribute("href"), link.getAttribute("target"))) link.target = "_blank";
        };
        const onSubmit = (e: SubmitEvent) => {
            const form = e.target as HTMLFormElement;
            if (form.method === "get" && opensAside(form.getAttribute("action"), form.getAttribute("target"))) form.target = "_blank";
        };
        document.addEventListener("click", onClick, true);
        document.addEventListener("submit", onSubmit, true);
        return () => {
            document.removeEventListener("click", onClick, true);
            document.removeEventListener("submit", onSubmit, true);
        };
    }, []);
    return null;
}
