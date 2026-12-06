# For directories that check an MCP server by building it (Glama). The server has no dependencies; it lists its tools
# without the Bevia app, and needs the Bevia app on the same computer to answer them.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY bin ./bin
ENV BEVIA_MCP_HOME=/app/.bevia
CMD ["node", "bin/bevia-mcp.mjs"]
