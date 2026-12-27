/** The parts of oidc-provider (which ships no types) that the connector uses. */
declare module 'oidc-provider' {
  import type { IncomingMessage, ServerResponse } from 'node:http';

  export interface Interaction {
    uid: string;
    grantId?: string;
    params: Record<string, unknown> & { client_id: string; redirect_uri: string; scope?: string };
    prompt: { name: string; reasons: string[]; details: Record<string, unknown> };
  }

  export interface Client {
    clientId: string;
    clientName?: string;
    redirectUris?: string[];
    grantTypeAllowed(type: string): boolean;
  }

  export interface Grant {
    jti: string;
    addOIDCScope(scope: string): void;
    addResourceScope(resource: string, scope: string): void;
    save(): Promise<string>;
  }

  export default class Provider {
    constructor(issuer: string, configuration: Record<string, unknown>);
    proxy: boolean;
    callback(): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    interactionDetails(req: IncomingMessage, res: ServerResponse): Promise<Interaction>;
    interactionFinished(
      req: IncomingMessage,
      res: ServerResponse,
      result: Record<string, unknown>,
      options?: { mergeWithLastSubmission?: boolean },
    ): Promise<void>;
    on(event: string, listener: (...args: never[]) => void): this;
    Grant: new (init: {
      accountId: string;
      clientId: string;
    }) => Grant;
    Client: { find(id: string): Promise<Client | undefined> };
  }

  export namespace interactionPolicy {
    class Check {
      static REQUEST_PROMPT: boolean;
      static NO_NEED_TO_PROMPT: boolean;
      constructor(
        reason: string,
        description: string,
        check: (ctx: { oidc: { result?: { login?: unknown } } }) => boolean,
      );
    }
    function base(): { get(name: string): { checks: { add(check: Check): void } } | undefined };
  }
}
