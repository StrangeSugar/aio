/**
 * CodeWebhookModal —— 配置 GitLab Webhook 的每仓库 Secret Token。
 *
 * 弹窗里同时展示该仓库专属的 webhook 地址（地址里带 code_graph_id），
 * 用户复制到 GitLab 项目的 Settings → Webhooks 即可。
 * Token 只写不回：保存后详情页只显示"已配置"。
 */
import { useTranslation } from 'react-i18next';
import { Alert, Button, Copy, Form, Input, Modal, Text } from 'tea-component';
import type { CodeSourcesStore } from './useCodeSources';

/** 与服务端一致：8~200 位可打印 ASCII，不含空白。 */
const SECRET_RE = /^[\x21-\x7E]{8,200}$/;

/** 生成 48 位十六进制随机 token。 */
function randomToken(): string {
  const buf = new Uint8Array(24);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function CodeWebhookModal({ store }: { store: CodeSourcesStore }) {
  const { t } = useTranslation();
  const {
    webhookOpen,
    webhookSecret,
    setWebhookSecret,
    savingWebhook,
    closeWebhookModal,
    handleSaveWebhookSecret,
    selected,
  } = store;

  if (!webhookOpen || !selected) return null;

  const secret = webhookSecret.trim();
  const valid = SECRET_RE.test(secret);
  const configured = Boolean(selected.webhook_secret_set);
  const webhookUrl = `${window.location.origin}/v3/webhook/gitlab/${selected.code_graph_id}`;

  return (
    <Modal
      visible
      caption={t('code.webhook.caption')}
      size="m"
      onClose={closeWebhookModal}
      disableEscape={savingWebhook}
    >
      <Modal.Body>
        <Form>
          <Form.Item label={t('code.webhook.urlLabel')} extra={t('code.webhook.urlHint')}>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded border bg-muted px-3 py-2 text-[12px] font-mono break-all select-all">
                {webhookUrl}
              </code>
              <Copy text={webhookUrl}>
                <Button>{t('common.copy')}</Button>
              </Copy>
            </div>
          </Form.Item>
          <Form.Item label={t('code.webhook.tokenLabel')} required extra={t('code.webhook.tokenHint')}>
            <div className="flex items-center gap-2">
              <Input
                size="full"
                value={webhookSecret}
                onChange={setWebhookSecret}
                placeholder={t('code.webhook.tokenPlaceholder')}
              />
              <Button onClick={() => setWebhookSecret(randomToken())}>{t('code.webhook.generate')}</Button>
            </div>
          </Form.Item>
          {!!secret && !valid && (
            <Form.Item>
              <Alert type="error">{t('code.webhook.invalid')}</Alert>
            </Form.Item>
          )}
          <Form.Item>
            <Alert type={configured ? 'success' : 'info'}>
              {configured ? t('code.webhook.statusSet') : t('code.webhook.statusUnset')}
            </Alert>
          </Form.Item>
        </Form>
        <Text theme="label" parent="div" className="text-[12px] leading-[18px]">
          {t('code.webhook.note')}
        </Text>
      </Modal.Body>
      <Modal.Footer>
        <Button
          type="primary"
          onClick={() => void handleSaveWebhookSecret(secret)}
          disabled={savingWebhook || !valid}
          loading={savingWebhook}
        >
          {t('code.webhook.save')}
        </Button>
        <Button onClick={() => void handleSaveWebhookSecret('')} disabled={savingWebhook || !configured}>
          {t('code.webhook.clear')}
        </Button>
        <Button onClick={closeWebhookModal} disabled={savingWebhook}>
          {t('common.cancel')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
