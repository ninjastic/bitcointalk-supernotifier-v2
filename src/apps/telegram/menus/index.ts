import type { Bot } from 'grammy';

import type IMenuContext from '../types/IMenuContext';

import { addIgnoredTopicLinkQuestion } from './ignoredTopicsMenu';
import { addIgnoredUserQuestion } from './ignoredUsersMenu';
import { addTrackedTopicUserQuestion, searchTrackedTopicsQuestion } from './trackedTopicsMenu';

function setupQuestionMiddlewares(bot: Bot<IMenuContext>): void {
  bot.use(
    addTrackedTopicUserQuestion,
    searchTrackedTopicsQuestion,
    addIgnoredTopicLinkQuestion,
    addIgnoredUserQuestion,
  );
}

export { setupQuestionMiddlewares };
