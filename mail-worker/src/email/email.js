import PostalMime from 'postal-mime';
import emailService from '../service/email-service';
import accountService from '../service/account-service';
import settingService from '../service/setting-service';
import attService from '../service/att-service';
import constant from '../const/constant';
import fileUtils from '../utils/file-utils';
import { emailConst, isDel, settingConst } from '../const/entity-const';
import emailUtils from '../utils/email-utils';
import roleService from '../service/role-service';
import userService from '../service/user-service';
import telegramService from '../service/telegram-service';
import aiService from '../service/ai-service';
import webhookService from '../service/webhook-service';
import { notifyMailWs } from '../websocket/notify';

export async function email(message, env, ctx) {
	try {
		const {
			receive,
			tgChatId,
			tgBotStatus,
			forwardStatus,
			forwardEmail,
			webhookStatus,
			webhookUrl,
			webhookRetry,
			webhookSecret,
			ruleEmail,
			ruleType,
			r2Domain,
			noRecipient,
			blackSubject,
			blackContent,
			blackFrom,
			aiCode,
			aiCodeFilter,
			domainList
		} = await settingService.query({ env });
		// 入站收件人可能是 punycode 形式（如 admin@jiezhistudio.xn--fiqs8s），
		// 而账号是 Unicode 形式（如 admin@jiezhistudio.中国），先归一化为 Unicode 再匹配账号。
		let toEmail = message.to;
		const [toLocal, toDomain] = message.to.split('@');
		if (toDomain && toDomain.includes('xn--')) {
			for (const d of domainList || []) {
				const domain = d.startsWith('@') ? d.slice(1) : d;
				if (new URL('http://' + domain).hostname === toDomain) {
					toEmail = toLocal + '@' + domain;
					break;
				}
			}
		}
		if (receive === settingConst.receive.CLOSE) {
			message.setReject('Service suspended');
			return;
		}
		const reader = message.raw.getReader();
		let content = '';
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			content += new TextDecoder().decode(value);
		}
		const email = await PostalMime.parse(content);


		const blockFlag = checkBlock(blackSubject, blackContent, blackFrom, email);
		if (blockFlag) {
			message.setReject('Message rejected');
			return;
		}
		let account = await accountService.selectByEmailIncludeDel({ env: env }, toEmail);
		if (!account) {
			const baseEmail = emailUtils.getBaseEmail(toEmail);
			if (baseEmail && baseEmail !== toEmail) {
				account = await accountService.selectByEmailIncludeDel({ env: env }, baseEmail);
			}
		}
		let availDomain = [];
		if (account && account.roleId) {
			const roleRow = await roleService.selectById({ env }, account.roleId);
			if (roleRow && roleRow.availDomain) {
				availDomain = roleRow.availDomain.split(',');
			}
		}
		if (!roleService.hasAvailDomainPerm(availDomain, toEmail)) {
			message.setReject('This email address is not allowed');
			return;
		}
		if (!email.to) {
			email.to = [{ address: toEmail, name: emailUtils.getName(toEmail)}]
		}
		const toName = email.to.find(item => item.address === toEmail)?.name || '';
		const subject = email.subject || '';
		const senderName = email.from?.name || '';
		const senderEmail = message.from;
		const replyToEmail = email.replyTo?.length ? email.replyTo[0].address : null;
		const rawHtml = email.html || '';
		const rawText = email.text || '';
		const createDate = new Date().toISOString();
		let userRow = null;
		if (account) {
			 userRow = await userService.selectById({ env }, account.userId);
		}
		let params = {
			userId: userRow?.id || 0,
			toEmail: toEmail,
			toName,
			fromName: senderName,
			fromEmail: senderEmail,
			replyToEmail,
			subject,
			rawHtml,
			rawText,
			isRead: isDel.NO,
			isStar: isDel.NO,
			createDate,
			attachments: []
		};
		// 附件需要先解析，入库前处理好附件信息
		for (const attachment of email.attachments || []) {
			attachment.key = constant.ATTACHMENT_PREFIX + await fileUtils.getBuffHash(attachment.content) + fileUtils.getFileExt(attachment.filename);
			attachment.size = attachment.content.byteLength;
			const result = await attService.saveAttachment({ env }, attachment, r2Domain);
			if (!result) {
				message.setReject('Failed to save attachment');
				return;
			}
			params.attachments.push(result);
		}
		// ai 识别
		if (aiCode === settingConst.aiCode.OPEN) {
			const aiFlag = await aiService.handleReceiveEmail({ env }, { email, aiCodeFilter });
			if (aiFlag) {
				message.setReject('Message rejected');
				return;
			}
		}
		const emailRow = await emailService.insert({ env }, params);
		if (emailRow.code === 0) {
			message.setReject('Failed to receive email');
			return;
		}
		emailRow = await emailService.completeReceive({ env }, account ? emailConst.status.RECEIVE : emailConst.status.NOONE, emailRow.emailId);
		// 收信成功后推送
		if (account) {
			 const emailInfo = await emailService.selectById({ env }, emailRow.emailId);
			 ctx.waitUntil(notifyMailWs({ env }, account.userId, emailInfo));
			if (tgBotStatus === settingConst.tgBotStatus.OPEN && tgChatId) {
				 ctx.waitUntil(telegramService.sendMailNotify({ env }, tgChatId, emailInfo));
			}
		}
		// 转发
		if (forwardStatus === settingConst.forwardStatus.OPEN && forwardEmail) {
			let forwardRule = null;
			if (ruleType === settingConst.ruleType.FORWARD) {
				forwardRule = emailService.matchForwardRule({ ruleEmail, userEmail: userRow?.email })
			}
			if (ruleType === settingConst.ruleType.FORWARD_ALL || forwardRule) {
				if (!noRecipient || account) {
					try {
						await message.forward(forwardEmail);
					} catch (e) {
						console.error('Forward failed', e);
					}
				}
			}
		}
		// webhook
		if (webhookStatus === settingConst.webhookStatus.OPEN && webhookUrl) {
			const emailInfo = await emailService.selectById({ env }, emailRow.emailId);
			if (emailInfo) {
				ctx.waitUntil(webhookService.handleReceiveEmail({ env }, emailInfo, webhookUrl, webhookRetry, webhookSecret));
			}
		}
	} catch (e) {
		console.error('Email handler error', e);
		message.setReject('Failed to receive email');
		return false;
	}
}

function checkBlock(blackSubject, blackContent, blackFrom, email) {
	let flag = false;
	const subject = email.subject || '';
	const text = email.text || '';
	const fromEmail = email.from?.address || '';
	if (blackSubject) {
		for (const s of blackSubject.split(',')) {
			if (s && subject.includes(s)) {
				flag = true;
				break;
			}
		}
	}
	if (!flag && blackContent) {
		for (const s of blackContent.split(',')) {
			if (s && text.includes(s)) {
				flag = true;
				break;
			}
		}
	}
	if (!flag && blackFrom) {
		for (const s of blackFrom.split(',')) {
			if (s && fromEmail.includes(s)) {
				flag = true;
				break;
			}
		}
	}
	return flag;
}

function getBaseEmail(email) {
	if (!email) return null;
	const parts = email.split('@');
	if (parts.length !== 2) return null;
	const [local, domain] = parts;
	if (!domain || !domain.includes('.')) return null;
	const domainParts = domain.split('.');
	if (domainParts.length < 2) return null;
	const baseDomain = domainParts.slice(-2).join('.');
	return `${local}@${baseDomain}`;
}
