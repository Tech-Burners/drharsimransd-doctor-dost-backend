// GET /config/public (no auth): the values the apps need before sign-in or to render
// screens, read from PlatformSetting. Nothing here is a secret and nothing here is trusted
// back from a client: the server re-reads PlatformSetting for every call and top-up.
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { PAISE_PER_RUPEE } from '../platformSetting/platformSetting.constants';
import { IST_TIMEZONE } from '../../../shared/time';
import { CALL_PHOTO_IMAGE_TYPES } from '../callPhoto/callPhoto.constants';

/**
 * Hydrated (not lean) so schema defaults apply to fields an older document lacks. With no
 * document yet, the documented schema defaults are shown (an unsaved PlatformSetting), as
 * the wallet's top-up limits already do; calls still refuse to start until one exists.
 */
const get = async () => {
  const s = (await PlatformSetting.findOne()) ?? new PlatformSetting();
  return {
    timezone: IST_TIMEZONE,
    currency: 'INR',
    // Day is [dayStartTime, nightStartTime), night is [nightStartTime, dayStartTime), IST.
    // The window a call starts in fixes its rate for the whole call (decision 5).
    rateWindows: {
      dayStartTime: s.dayStartTime,
      nightStartTime: s.nightStartTime,
    },
    // A call cannot start below this wallet balance; it must also cover one minute.
    minCallBalancePaise: s.minWalletPaise,
    wallet: {
      minTopupPaise: s.minTopupPaise,
      maxTopupPaise: s.maxTopupPaise,
      // Top-ups are whole rupees (decision 22).
      topupStepPaise: PAISE_PER_RUPEE,
    },
    // Patient photo sharing for calls. The server re-checks every limit on upload and attach.
    callPhotos: {
      maxBytes: s.callPhotoMaxBytes,
      maxPdfBytes: s.callPhotoAllowPdf ? s.callPhotoPdfMaxBytes : null,
      maxPerCall: s.callPhotoMaxPerCall,
      acceptedTypes: [...CALL_PHOTO_IMAGE_TYPES, ...(s.callPhotoAllowPdf ? ['application/pdf'] : [])],
    },
    // The call recording consent version to show and accept (POST /users/me/consents).
    recordingConsent: {
      version: s.recordingConsentVersion,
    },
  };
};

export const publicConfigService = { get };
