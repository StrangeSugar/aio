/**
 * CodeDescriptionModal —— 修改仓库说明（description）。
 * 无内部状态：输入值 / 提交中状态与提交逻辑均由 useCodeSources 提供。
 */
import { useTranslation } from 'react-i18next';
import { Button, Form, Input, Modal } from 'tea-component';
import type { CodeSourcesStore } from './useCodeSources';

export function CodeDescriptionModal({ store }: { store: CodeSourcesStore }) {
  const { t } = useTranslation();
  const {
    descOpen,
    formDescEdit,
    setFormDescEdit,
    savingDesc,
    closeDescModal,
    handleSaveDescription,
  } = store;

  if (!descOpen) return null;

  return (
    <Modal
      visible
      caption={t('code.descEdit.caption')}
      size="m"
      onClose={closeDescModal}
      disableEscape={savingDesc}
    >
      <Modal.Body>
        <Form>
          <Form.Item label={t('code.register.description')} extra={t('code.register.descriptionExtra')}>
            <Input.TextArea
              size="full"
              rows={4}
              value={formDescEdit}
              onChange={setFormDescEdit}
              placeholder={t('code.register.descriptionPlaceholder')}
              maxLength={500}
            />
          </Form.Item>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button
          type="primary"
          onClick={() => void handleSaveDescription()}
          disabled={savingDesc}
          loading={savingDesc}
        >
          {t('common.save')}
        </Button>
        <Button onClick={closeDescModal} disabled={savingDesc}>
          {t('common.cancel')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
