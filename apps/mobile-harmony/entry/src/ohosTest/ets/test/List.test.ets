import starterAvatarTest from './StarterAvatar.test';
import waitingReplyTest from './WaitingReply.test';
import securityTest from './Security.test';
import uiSmokeTest from './UiSmoke.test';
import pairingTest from './Pairing.test';
import richChatTest from './RichChat.test';
import chartMarkdownTest from './ChartMarkdown.test';
import mathMarkdownTest from './MathMarkdown.test';
import discussionRecordingPanelTest from './DiscussionRecordingPanel.test';
import p2pLinkTest from './P2pLink.test';

export default function testsuite(): void { starterAvatarTest(); waitingReplyTest(); securityTest(); uiSmokeTest(); pairingTest(); richChatTest(); mathMarkdownTest(); chartMarkdownTest(); discussionRecordingPanelTest(); p2pLinkTest(); }
