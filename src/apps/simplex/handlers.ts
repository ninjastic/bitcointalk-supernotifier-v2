import type { CEvt, T } from '@simplex-chat/types';

import { findForumUid, parseForumUid } from '##/domain/users/forum-account';
import logger from '##/platform/logger';

import type { SimpleX } from './main';

type Handlers = Record<string, (r: any, simpleX: SimpleX) => Promise<void>>;

function uidPrompt(username: string) {
  return `I couldn't automatically find your account *${username}*.\nWhat's your BitcoinTalk UID?\n\nSend *RESET* to try another username.`;
}

function setupConfirmation(username: string, uid: number) {
  return `Is this your BitcoinTalk account?\n\nUsername: *${username}*\nForum UID: *${uid}*\n\n*OK* to confirm\n*RESET* to start again`;
}

export async function handleChatMessage(
  chatItem: T.AChatItem,
  content: T.MsgContent,
  simpleX: SimpleX,
): Promise<void> {
  if (chatItem.chatInfo.type !== 'direct' || !chatItem.chatInfo.contact.contactId) return;
  if (content.type !== 'text') return;

  const { contactId } = chatItem.chatInfo.contact;
  const { text } = content;

  if (!simpleX.connectedUsers.has(contactId)) {
    simpleX.connectedUsers.add(contactId);
    logger.info({ contactId }, `Contact ${contactId} connected`);
  }

  logger.info({ contactId, text }, 'New chat message');

  let user = await simpleX.db.getUser(contactId);

  if (!user) {
    logger.warn({ contactId }, 'User not found in database');
    return;
  }

  const conversation = await simpleX.db.getConversation(contactId);

  if (conversation?.data.step) {
    if (
      conversation.data.step !== 'waiting-for-username' &&
      text.trim().toLowerCase() === 'reset'
    ) {
      await simpleX.db.updateConversation(contactId, {
        step: 'waiting-for-username',
        forum_username: null,
        forum_user_uid: null,
      });
      await simpleX.sendMessage(contactId, "Let's try again... What is your BitcoinTalk username?");
      return;
    }

    switch (conversation.data.step) {
      case 'waiting-for-username': {
        const username = text.trim();
        if (!username || username.startsWith('/')) {
          await simpleX.sendMessage(contactId, 'What is your BitcoinTalk username?');
          return;
        }

        const uid = await findForumUid(username);
        await simpleX.db.updateConversation(contactId, {
          step: uid === null ? 'waiting-for-forum-uid' : 'confirm-setup',
          forum_username: username,
          forum_user_uid: uid,
        });
        await simpleX.sendMessage(
          contactId,
          uid === null ? uidPrompt(username) : setupConfirmation(username, uid),
        );
        return;
      }

      case 'waiting-for-forum-uid': {
        const uid = parseForumUid(text);
        if (uid === null) {
          await simpleX.sendMessage(contactId, 'Please enter your numeric BitcoinTalk UID.');
          return;
        }

        const username = conversation.data.forum_username;
        await simpleX.db.updateConversation(contactId, {
          step: 'confirm-setup',
          forum_username: username,
          forum_user_uid: uid,
        });
        await simpleX.sendMessage(contactId, setupConfirmation(username, uid));
        return;
      }

      case 'confirm-setup': {
        if (text.toLowerCase() === 'ok') {
          user = await simpleX.db.updateUser(contactId, {
            forum_username: conversation.data.forum_username,
            forum_user_uid: conversation.data.forum_user_uid,
            enable_mentions: true,
            enable_merits: true,
          });

          await simpleX.db.deleteConversation(contactId);

          await simpleX.sendMessage(
            contactId,
            `Great, you're good to go!\n\n` +
              `You will receive notifications for mentions and merits.\n\n` +
              `*Mentions:* ${user.enable_mentions ? 'Enabled' : 'Disabled'}\n` +
              `*Merits:* ${user.enable_merits ? 'Enabled' : 'Disabled'}\n\n` +
              `- Toggle them with */mentions* and */merits*\n` +
              `- Use */help* to see all commands.\n`,
          );

          logger.info({ contactId }, 'New contact configured');
        }

        return;
      }
    }
  }

  if (text.startsWith('/')) {
    // eslint-disable-next-line regexp/no-useless-quantifier
    const command = text.match(/(\/\w+)\s?(.*)?/);
    if (!command) return;

    switch (command[1]) {
      case '/help': {
        const commands = [
          '*/mentions* - Toggle mention notifications',
          '*/merits* - Toggle merit notifications',
          '*/only_direct* - Toggle only direct mentions (@username) and quotes',
          '',
          '*/topic ID* - Adds tracked topic',
          '*/del_topic ID* - Deletes a tracked topic',
          '*/list_topics* - Lists tracked topics',
          '',
          '*/ignoretopic ID* - Adds tracked topic',
          '*/del_ignoredtopic ID* - Deletes a tracked topic',
          '*/list_ignoretopics* - Lists tracked topics',
          '',
          '*/phrase TEXT* - Adds tracked phrase',
          '*/del_phrase TEXT* - Deletes a tracked phrase',
          '*/list_phrases* - Lists tracked phrases',
          '',
          '*/user TEXT* - Adds tracked user',
          '*/del_user TEXT* - Deletes a tracked user',
          '*/list_users* - Lists tracked users',
          '',
          '*/ignoreuser TEXT* - Adds ignored user',
          '*/del_ignoreuser TEXT* - Deletes an ignored user',
          '*/list_ignoreusers* - Lists ignored users',
          '',
          '*/invite* - Get the bot invite address',
          '*/reset* - Restart bot setup',
        ];
        const message = `Commands:\n\n${commands.join('\n')}`;

        await simpleX.sendMessage(contactId, message);
        break;
      }
      case '/invite': {
        await simpleX.sendMessage(contactId, `\`${simpleX.address}\``);
        break;
      }
      case '/reset': {
        await simpleX.db.deleteConversation(contactId);
        await simpleX.db.updateUser(contactId, {
          forum_username: null,
          forum_user_uid: null,
          enable_mentions: false,
          enable_merits: false,
        });

        await simpleX.sendMessage(
          contactId,
          'Hello, Welcome to the BitcoinTalk SuperNotifier!\n\nWhat is your BitcoinTalk username?',
        );

        await simpleX.db.createConversation({
          contact_id: contactId,
          data: { step: 'waiting-for-username', forum_username: null, forum_user_uid: null },
        });

        break;
      }
      case '/info': {
        const infoUser = await simpleX.db.getUser(contactId);
        await simpleX.sendMessage(contactId, `\`${JSON.stringify(infoUser)}\``);
        break;
      }
      case '/mentions': {
        await simpleX.db.updateUser(contactId, { enable_mentions: !user.enable_mentions });
        await simpleX.sendMessage(
          contactId,
          `Mentions notifications are now *${user.enable_mentions ? 'disabled' : 'enabled'}*`,
        );
        break;
      }
      case '/merits': {
        await simpleX.db.updateUser(contactId, { enable_merits: !user.enable_merits });
        await simpleX.sendMessage(
          contactId,
          `Merits notifications are now *${user.enable_merits ? 'disabled' : 'enabled'}*`,
        );
        break;
      }
      case '/only_direct': {
        await simpleX.db.updateUser(contactId, { only_direct: !user.only_direct });
        await simpleX.sendMessage(
          contactId,
          `Only direct mentions and quotes are now *${user.only_direct ? 'disabled' : 'enabled'}*`,
        );
        break;
      }

      case '/topic': {
        if (command[2]) {
          let topicId = Number(command[2]);

          if (Number.isNaN(topicId)) {
            const urlRegex = /topic=(\d+)/;
            const match = text.match(urlRegex);
            if (match && match[1]) {
              topicId = Number(match[1]);
            } else {
              await simpleX.sendMessage(contactId, `Error: Provided topic is invalid`);
              break;
            }
          }

          const isExistent = await simpleX.db.getTrackedTopic(contactId, topicId);
          if (isExistent) {
            await simpleX.sendMessage(contactId, `Error: Topic *${topicId}* already being tracked`);
            break;
          }

          await simpleX.db.createTrackedTopic({ contact_id: contactId, topic_id: topicId });
          await simpleX.sendMessage(contactId, `Topic *${topicId}* is now being tracked`);
        }
        break;
      }
      case '/list_topics': {
        const trackedTopics = await simpleX.db.getTrackedTopics({ contact_id: contactId });
        await simpleX.sendMessage(
          contactId,
          `Tracked topics: ${trackedTopics.map((topic) => `*${topic.topic_id}*`).join(', ')}`,
        );
        break;
      }
      case '/del_topic': {
        if (command[2]) {
          const topicId = Number(command[2]);

          await simpleX.db.deleteTrackedTopic(contactId, topicId);
          await simpleX.sendMessage(contactId, `Topic *${topicId}* is no longer being tracked`);
        }
        break;
      }

      case '/ignoretopic': {
        if (command[2]) {
          let topicId = Number(command[2]);

          if (Number.isNaN(topicId)) {
            const urlRegex = /topic=(\d+)/;
            const match = text.match(urlRegex);
            if (match && match[1]) {
              topicId = Number(match[1]);
            } else {
              await simpleX.sendMessage(contactId, `Error: Provided topic is invalid`);
              break;
            }
          }

          const isExistent = await simpleX.db.getIgnoredTopic(contactId, topicId);
          if (isExistent) {
            await simpleX.sendMessage(contactId, `Error: Topic *${topicId}* already being ignored`);
            break;
          }

          await simpleX.db.createIgnoredTopic({ contact_id: contactId, topic_id: topicId });
          await simpleX.sendMessage(contactId, `Topic *${topicId}* is now being ignored`);
        }
        break;
      }
      case '/list_ignoretopics': {
        const ignoredTopics = await simpleX.db.getIgnoredTopics({ contact_id: contactId });
        await simpleX.sendMessage(
          contactId,
          `Ignored topics: ${ignoredTopics.map((topic) => `*${topic.topic_id}*`).join(', ')}`,
        );
        break;
      }
      case '/del_ignoredtopic': {
        if (command[2]) {
          const topicId = Number(command[2]);

          await simpleX.db.deleteIgnoredTopic(contactId, topicId);
          await simpleX.sendMessage(contactId, `Topic *${topicId}* is no longer being ignored`);
        }
        break;
      }

      case '/phrase': {
        if (command[2]) {
          const phrase = command[2];
          const lowercasePhrase = phrase.toLowerCase();

          const isExistent = await simpleX.db.getTrackedPhrase(contactId, lowercasePhrase);
          if (isExistent) {
            await simpleX.sendMessage(
              contactId,
              `Error: Phrase *${lowercasePhrase}* already being tracked`,
            );
            break;
          }

          await simpleX.db.createTrackedPhrase({ contact_id: contactId, phrase: lowercasePhrase });
          await simpleX.sendMessage(contactId, `Phrase *${lowercasePhrase}* is now being tracked`);
        }
        break;
      }
      case '/list_phrases': {
        const trackedPhrases = await simpleX.db.getTrackedPhrases({ contact_id: contactId });
        await simpleX.sendMessage(
          contactId,
          `Tracked phrases: ${trackedPhrases.map((phrase) => `*${phrase.phrase}*`).join(', ')}`,
        );
        break;
      }
      case '/del_phrase': {
        if (command[2]) {
          const phrase = command[2];
          const lowercasePhrase = phrase.toLowerCase();

          await simpleX.db.deleteTrackedPhrase(contactId, lowercasePhrase);
          await simpleX.sendMessage(contactId, `Phrase *${phrase}* is no longer being tracked`);
        }
        break;
      }

      case '/user': {
        if (command[2]) {
          const username = command[2];
          const lowercaseUser = username.toLowerCase();

          const isExistent = await simpleX.db.getTrackedUser(contactId, lowercaseUser);
          if (isExistent) {
            await simpleX.sendMessage(
              contactId,
              `Error: User *${lowercaseUser}* already being tracked`,
            );
            break;
          }

          await simpleX.db.createTrackedUser({ contact_id: contactId, username: lowercaseUser });
          await simpleX.sendMessage(contactId, `User *${lowercaseUser}* is now being tracked`);
        }
        break;
      }
      case '/list_users': {
        const trackedUsers = await simpleX.db.getTrackedUsers({ contact_id: contactId });
        await simpleX.sendMessage(
          contactId,
          `Tracked users: ${trackedUsers.map(({ username }) => `*${username}*`).join(', ')}`,
        );
        break;
      }
      case '/del_user': {
        if (command[2]) {
          const username = command[2];
          const lowercaseUser = username.toLowerCase();

          await simpleX.db.deleteTrackedUser(contactId, lowercaseUser);
          await simpleX.sendMessage(
            contactId,
            `User *${lowercaseUser}* is no longer being tracked`,
          );
        }
        break;
      }

      case '/ignoreuser': {
        if (command[2]) {
          const username = command[2];
          const lowercaseUser = username.toLowerCase();

          const isExistent = await simpleX.db.getIgnoredUser(contactId, lowercaseUser);
          if (isExistent) {
            await simpleX.sendMessage(
              contactId,
              `Error: User *${lowercaseUser}* already being ignored`,
            );
            break;
          }

          await simpleX.db.createIgnoredUser({ contact_id: contactId, username: lowercaseUser });
          await simpleX.sendMessage(contactId, `User *${lowercaseUser}* is now being ignored`);
        }
        break;
      }
      case '/list_ignoreusers': {
        const ignoredUsers = await simpleX.db.getIgnoredUsers({ contact_id: contactId });
        await simpleX.sendMessage(
          contactId,
          `Ignored users: ${ignoredUsers.map(({ username }) => `*${username}*`).join(', ')}`,
        );
        break;
      }
      case '/del_ignoreuser': {
        if (command[2]) {
          const username = command[2];
          const lowercaseUser = username.toLowerCase();

          await simpleX.db.deleteIgnoredUser(contactId, lowercaseUser);
          await simpleX.sendMessage(
            contactId,
            `User *${lowercaseUser}* is no longer being ignored`,
          );
        }
        break;
      }
    }
  }
}

export const handlers: Handlers = {
  receivedContactRequest: async (r: CEvt.ReceivedContactRequest, simpleX) => {
    const { contactId } = await simpleX.chat.apiAcceptContactRequest(
      r.contactRequest.contactRequestId,
    );

    await simpleX.chat.wait(
      'contactConnected',
      (evt) => evt.contact.contactId === contactId,
      30_000,
    );

    await simpleX.addConnectedUser(contactId);

    const user = await simpleX.db.getUser(contactId);
    if (user) {
      logger.info({ contactId }, 'User already exists, skipping creation');
      return;
    }

    await simpleX.db.createUser({
      contact_id: contactId,
      forum_username: null,
      forum_user_uid: null,
      enable_mentions: false,
      enable_merits: false,
      only_direct: false,
    });

    await simpleX.db.createConversation({
      contact_id: contactId,
      data: { step: 'waiting-for-username', forum_username: null, forum_user_uid: null },
    });
  },
  contactConnected: async (r: CEvt.ContactConnected, simpleX) => {
    const { contactId } = r.contact;
    await simpleX.addConnectedUser(contactId);

    let user = await simpleX.db.getUser(contactId);
    if (!user) {
      await simpleX.db.createUser({
        contact_id: contactId,
        forum_username: null,
        forum_user_uid: null,
        enable_mentions: false,
        enable_merits: false,
        only_direct: false,
      });

      await simpleX.db.createConversation({
        contact_id: contactId,
        data: { step: 'waiting-for-username', forum_username: null, forum_user_uid: null },
      });

      await simpleX.sendMessage(
        contactId,
        'Hello, Welcome to the BitcoinTalk SuperNotifier!\n\nWhat is your BitcoinTalk username?',
      );
      return;
    }

    const conversation = await simpleX.db.getConversation(contactId);
    if (!conversation?.data.step) return;

    switch (conversation.data.step) {
      case 'waiting-for-username': {
        await simpleX.sendMessage(
          contactId,
          'Hello, Welcome to the BitcoinTalk SuperNotifier!\n\nWhat is your BitcoinTalk username?',
        );
        break;
      }
      case 'waiting-for-forum-uid': {
        await simpleX.sendMessage(contactId, uidPrompt(conversation.data.forum_username));
        break;
      }
      case 'confirm-setup': {
        await simpleX.sendMessage(
          contactId,
          setupConfirmation(conversation.data.forum_username, conversation.data.forum_user_uid),
        );
        break;
      }
    }
  },
  pendingSubSummary: async () => {},
  acceptingContactRequest: async () => {},
  memberSubSummary: async () => {},
  chatError: async (r: CEvt.ChatError) => {
    if (r.chatError.type === 'error') {
      logger.warn({ type: r.chatError, error: r.chatError }, 'Chat error');
    }
  },
  newChatItems: async (r: CEvt.NewChatItems, simpleX) => {
    for (const chatItem of r.chatItems) {
      if (
        chatItem.chatItem.content.type !== 'rcvMsgContent' ||
        chatItem.chatItem.content.msgContent.type !== 'text'
      )
        continue;
      await handleChatMessage(chatItem, chatItem.chatItem.content.msgContent, simpleX);
    }
  },
  contactDeletedByContact: async (r: CEvt.ContactDeletedByContact, simpleX) => {
    await simpleX.deleteContact(r.contact.contactId);
  },
};
