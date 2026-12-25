import nextTurnTest from './NextTurn.test';
import longChatTest from './LongChat.test';
import starterAvatarTest from './StarterAvatar.test';
import waitingReplyTest from './WaitingReply.test';
import securityTest from './Security.test';
import uiSmokeTest from './UiSmoke.test';
import pairingTest from './Pairing.test';
import richChatTest from './RichChat.test';
import chartMarkdownTest from './ChartMarkdown.test';
import mathMarkdownTest from './MathMarkdown.test';
import p2pLinkTest from './P2pLink.test';

export default function testsuite(): void { nextTurnTest(); longChatTest(); starterAvatarTest(); waitingReplyTest(); securityTest(); uiSmokeTest(); pairingTest(); richChatTest(); mathMarkdownTest(); chartMarkdownTest(); p2pLinkTest(); }
