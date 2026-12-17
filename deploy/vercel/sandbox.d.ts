declare module '@vercel/sandbox' {
  export interface SandboxInstance {
    domain(port: number): string;
    runCommand(options: { cmd: string; args: string[]; detached?: boolean }): Promise<unknown>;
  }

  export const Sandbox: {
    get(options: { name: string; resume?: boolean; token?: string; teamId?: string; projectId?: string }): Promise<SandboxInstance>;
  };
}

interface VercelRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse {
  setHeader(name: string, value: string): void;
  status(code: number): {
    json(body: unknown): void;
    end(): void;
  };
}
