import { QueryClient, QueryFunction } from "@tanstack/react-query";

function getToken(): string | null {
    try {
        return localStorage.getItem("token");
    } catch {
        // Storage bloccato (navigazione privata, permessi): nessuna sessione salvata.
        return null;
    }
}

/** Evento globale: il token non è più valido e l'utente va riportato al login. */
export const AUTH_EXPIRED_EVENT = "auth:expired";

function notifyIfUnauthorized(res: Response) {
    if (res.status === 401 && getToken()) {
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
}

async function throwIfResNotOk(res: Response) {
    notifyIfUnauthorized(res);
    if (!res.ok) {
        let message = res.statusText;
        try {
            const data = await res.json();
            message = data.message || message;
        } catch {
            const text = await res.text();
            if (text) message = text;
        }
        throw new Error(message);
    }
}

export async function apiRequest<T = unknown>(
    method: string,
    url: string,
    data?: unknown | undefined,
): Promise<T> {
    const token = getToken();
    const headers: Record<string, string> = {};

    if (data) {
        headers["Content-Type"] = "application/json";
    }

    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const res = await fetch(url, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
        credentials: "include",
    });

    await throwIfResNotOk(res);
    if (res.status === 204) {
        return undefined as T;
    }
    return res.json();
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: { on401: UnauthorizedBehavior }) => QueryFunction<T> =
    ({ on401: unauthorizedBehavior }) =>
    async ({ queryKey }) => {
        const token = getToken();
        const headers: Record<string, string> = {};

        if (token) {
            headers["Authorization"] = `Bearer ${token}`;
        }

        const res = await fetch(queryKey.join("/") as string, {
            credentials: "include",
            headers,
        });

        if (unauthorizedBehavior === "returnNull" && res.status === 401) {
            return null;
        }

        await throwIfResNotOk(res);
        return await res.json();
    };

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            queryFn: getQueryFn({ on401: "throw" }),
            refetchInterval: false,
            refetchOnWindowFocus: false,
            staleTime: 30000,
            retry: false,
        },
        mutations: {
            retry: false,
        },
    },
});
