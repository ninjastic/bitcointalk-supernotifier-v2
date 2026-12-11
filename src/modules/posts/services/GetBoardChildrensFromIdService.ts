import type Board from '../infra/typeorm/entities/Board';

import { getBoardWithChildren } from './boardsCache';

export default class GetBoardChildrensFromIdService {
  public async execute(board_id: number): Promise<Board[]> {
    return getBoardWithChildren(board_id);
  }
}
