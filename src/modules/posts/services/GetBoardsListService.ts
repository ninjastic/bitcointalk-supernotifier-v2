import type Board from '../infra/typeorm/entities/Board';
import type { OrganizedBoardNode } from './boardsCache';

import { getBoardsOrganized, getBoardsRaw } from './boardsCache';

export default class GetBoardsListService {
  public async execute(raw: true): Promise<Board[]>;
  public async execute(raw?: false): Promise<OrganizedBoardNode[]>;
  public async execute(raw: boolean): Promise<Board[] | OrganizedBoardNode[]>;
  public async execute(raw = false): Promise<Board[] | OrganizedBoardNode[]> {
    if (raw) {
      return getBoardsRaw();
    }

    return getBoardsOrganized();
  }
}
