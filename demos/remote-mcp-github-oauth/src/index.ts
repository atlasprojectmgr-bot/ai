import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { Octokit } from "octokit";
import { z } from "zod";
import { GitHubHandler } from "./github-handler";

type Props = {
  login: string;
  name: string;
  email: string;
  accessToken: string;
};

function createServer() {
  const server = new McpServer({
    name: "GitHub Repository Creator",
    version: "1.0.0",
  });

  const props = getMcpAuthContext()?.props as Props | undefined;

  // Register the tool even before OAuth completes so ChatGPT can discover
  // its name and input schema during the initial MCP handshake.
  // The handler itself remains protected by the authenticated access-token check.
  server.registerTool(
    "create_repository",
    {
      description:
        "Create a GitHub repository for the authenticated user. Supports private and public repositories. Private is the default. Requires an authenticated GitHub connection.",
      inputSchema: z.object({
        name: z.string()
          .trim()
          .min(1)
          .max(100)
          .regex(
            /^[A-Za-z0-9._-]+$/,
            "Use only letters, numbers, periods, hyphens, and underscores."
          ),
        description: z.string().max(350).optional().default(""),
        visibility: z.enum(["private", "public"]).default("private"),
        initialize_with_readme: z.boolean().default(true),
      }),
    },
    async ({
      name,
      description,
      visibility,
      initialize_with_readme,
    }) => {
      // Discovery is public, but execution requires a valid OAuth-derived
      // GitHub access token supplied by the authenticated MCP context.
      if (!props?.accessToken) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "GitHub authentication is required. Connect or reauthorize the Repository Creator app before creating a repository.",
            },
          ],
        };
      }

      try {
        const octokit = new Octokit({
          auth: props.accessToken,
        });

        const response =
          await octokit.rest.repos.createForAuthenticatedUser({
            name,
            description,
            private: visibility === "private",
            auto_init: initialize_with_readme,
          });

        const repository = response.data;

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  name: repository.name,
                  full_name: repository.full_name,
                  visibility: repository.private
                    ? "private"
                    : "public",
                  url: repository.html_url,
                  default_branch: repository.default_branch,
                  owner: props.login,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error: unknown) {
        const status =
          typeof error === "object" &&
          error !== null &&
          "status" in error
            ? (error as { status?: number }).status
            : undefined;

        const message =
          error instanceof Error
            ? error.message
            : "Unknown GitHub API error";

        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Repository creation failed${
                status ? ` (HTTP ${status})` : ""
              }: ${message}`,
            },
          ],
        };
      }
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer);

const apiHandler = {
  fetch(request: Request, bindings: Env, ctx: ExecutionContext) {
    return mcpHandler(request, bindings, ctx);
  },
} satisfies ExportedHandler<Env>;

export default new OAuthProvider<Env>({
  apiHandler,
  apiRoute: "/mcp",
  authorizeEndpoint: "/authorize",
  clientRegistrationEndpoint: "/register",
  defaultHandler: GitHubHandler as any,
  tokenEndpoint: "/token",
  resourceMetadata: {
    resource: env.MCP_RESOURCE,
  },
});
