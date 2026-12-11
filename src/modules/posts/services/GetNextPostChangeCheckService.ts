import { injectable } from 'tsyringe';

/**
 * Post rescrapes are scheduled under `rescrapePost:*` keys (see PostScraper), which are
 * consumed by the checker worker. Nothing writes `RescrapeForChanges:*` keys anymore, so
 * there is nothing to look up (and no reason to scan Redis for it on a public request).
 */
@injectable()
export default class GetNextPostChangeCheckService {
  public async execute({ post_id }: { post_id: number }): Promise<number | undefined> {
    if (!Number.isFinite(Number(post_id))) {
      return undefined;
    }

    return undefined;
  }
}
