import { Client } from '@elastic/elasticsearch';
import { HttpConnection } from '@elastic/transport';

let client: Client | undefined;

export function getElasticClient(): Client {
  if (client) return client;
  const node = process.env.ELASTIC_SEARCH_URL;
  if (!node) throw new Error('ELASTIC_SEARCH_URL is required to use Elasticsearch');

  client = new Client({
    node,
    auth: {
      username: process.env.ELASTIC_SEARCH_USER,
      password: process.env.ELASTIC_SEARCH_PASSWORD,
    },
    compression: true,
    requestTimeout: 5 * 60 * 1000,
    Connection: HttpConnection,
  });

  return client;
}
