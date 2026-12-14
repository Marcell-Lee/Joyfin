import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    // Keep the reader inside the system bars and desktop window controls.
    stage.getMainWindowSync().setWindowLayoutFullScreen(false).catch(() => {
      // Some desktop window modes manage their own insets.
    });
    stage.loadContent('pages/Index');
  }
}
