import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { handleRequest } = await import(pathToFileURL(join(process.argv[2], 'server.mjs')));
const server = createServer((request, response) =>
  handleRequest(request, response, server.address().port));
server.listen(0, '127.0.0.1', () => {
  process.send({ port: server.address().port });
});

// Also stop if the controller exits without completing its cleanup.
process.on('disconnect', () => process.exit(0));
