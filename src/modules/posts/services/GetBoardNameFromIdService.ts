import { injectable } from 'tsyringe';

import { getBoardNameById } from './boardsCache';

@injectable()
export default class GetBoardNameFromIdService {
  public async execute(board_id: number): Promise<string | null> {
    return getBoardNameById(board_id);
  }
}
