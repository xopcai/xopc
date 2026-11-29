export interface FeishuSdkLogger {
  error: (...msg: unknown[]) => void;
  warn: (...msg: unknown[]) => void;
  info: (...msg: unknown[]) => void;
  debug: (...msg: unknown[]) => void;
  trace: (...msg: unknown[]) => void;
}

export interface FeishuMessageEnvelope<T = Record<string, unknown>> {
  code?: number;
  msg?: string;
  data?: T;
  message_id?: string;
  image_key?: string;
  file_key?: string;
  card_id?: string;
  tenant_access_token?: string;
}

export interface FeishuMessageRecord {
  message_id?: string;
  sender_type?: string;
  senderType?: string;
  body?: { content?: string };
  content?: string;
  message?: { content?: string };
}

export interface FeishuApiClient {
  auth: {
    tenantAccessToken: {
      internal(params: {
        data: { app_id?: string; app_secret?: string };
      }): Promise<FeishuMessageEnvelope<{ tenant_access_token?: string }>>;
    };
  };
  im: {
    messageResource: {
      get(
        params: {
          path: { message_id: string; file_key: string };
          params: { type: 'image' | 'file' };
        },
        options?: { timeout?: number; signal?: AbortSignal },
      ): Promise<{ getReadableStream(): unknown }>;
    };
    message: {
      get(params: {
        path: { message_id: string };
      }): Promise<FeishuMessageEnvelope<FeishuMessageRecord> & FeishuMessageRecord>;
      create(params: {
        params: { receive_id_type: 'open_id' | 'chat_id' };
        data: { receive_id: string; msg_type: string; content: string };
      }): Promise<FeishuMessageEnvelope<{ message_id?: string }>>;
      reply(params: {
        path: { message_id: string };
        data: { msg_type: string; content: string; reply_in_thread?: boolean };
      }): Promise<FeishuMessageEnvelope<{ message_id?: string }>>;
    };
    v1: {
      message: {
        update(params: {
          path: { message_id: string };
          data: { msg_type: string; content: string };
        }): Promise<FeishuMessageEnvelope>;
      };
      messageReaction: {
        create(params: {
          path: { message_id: string };
          data: { reaction_type: { emoji_type: string } };
        }): Promise<FeishuMessageEnvelope>;
        list(params: {
          path: { message_id: string };
          params: { reaction_type?: string };
        }): Promise<FeishuMessageEnvelope>;
        delete(params: {
          path: { message_id: string; reaction_id: string };
        }): Promise<FeishuMessageEnvelope>;
      };
      pin: {
        create(params: { data: { message_id: string } }): Promise<FeishuMessageEnvelope>;
        delete(params: { path: { message_id: string } }): Promise<FeishuMessageEnvelope>;
        list(params: {
          params: {
            chat_id: string;
            start_time?: string;
            end_time?: string;
            page_size?: number;
            page_token?: string;
          };
        }): Promise<FeishuMessageEnvelope>;
      };
      image: {
        create(params: {
          data: { image_type: string; image: unknown };
        }): Promise<FeishuMessageEnvelope<{ image_key?: string }>>;
      };
      file: {
        create(params: {
          data: { file_type: string; file_name: string; file: unknown };
        }): Promise<FeishuMessageEnvelope<{ file_key?: string }>>;
      };
      chat: {
        list(params: { params: { page_size?: number } }): Promise<FeishuMessageEnvelope>;
      };
    };
  };
  cardkit: {
    v1: {
      card: {
        create(params: { data: { type: string; data: string } }): Promise<FeishuMessageEnvelope>;
        settings(params: {
          path: { card_id: string };
          data: { settings: string; sequence: number; uuid: string };
        }): Promise<FeishuMessageEnvelope>;
      };
      cardElement: {
        content(params: {
          path: { card_id: string; element_id: string };
          data: { content: string; sequence: number; uuid: string };
        }): Promise<FeishuMessageEnvelope>;
      };
    };
  };
  contact: {
    user: {
      get(params: {
        path: { user_id: string };
        params: { user_id_type: string };
      }): Promise<FeishuMessageEnvelope<{ user?: { name?: string }; name?: string }>>;
    };
  };
  drive: {
    v1: {
      file: {
        list(params: { params: { page_size?: number } }): Promise<FeishuMessageEnvelope>;
      };
    };
  };
  wiki: {
    v2: {
      space: {
        list(params: { params: { page_size?: number } }): Promise<FeishuMessageEnvelope>;
      };
    };
  };
  bitable: {
    v1: {
      app: {
        list(params: { params: { page_size?: number } }): Promise<FeishuMessageEnvelope>;
      };
    };
  };
}

export interface FeishuEventDispatcher {
  register(handlers: Record<string, (data: unknown) => Promise<void> | void>): FeishuEventDispatcher;
  invoke(envelope: unknown, options?: { needCheck?: boolean }): Promise<unknown>;
}

export interface FeishuWsClient {
  start(options: { eventDispatcher: FeishuEventDispatcher }): Promise<void> | void;
  close(options?: { force?: boolean }): void;
}

export interface FeishuSdkModule {
  LoggerLevel: { info: unknown };
  Client: new (options: {
    appId?: string;
    appSecret?: string;
    logger?: FeishuSdkLogger;
    loggerLevel?: unknown;
    domain?: string;
  }) => FeishuApiClient;
  EventDispatcher: new (options: {
    verifyChallenge?: boolean;
    encryptKey?: string;
    verificationToken?: string;
    logger?: FeishuSdkLogger;
    loggerLevel?: unknown;
  }) => FeishuEventDispatcher;
  WSClient: new (options: {
    appId?: string;
    appSecret?: string;
    onReady?: () => void;
    onError?: (error: unknown) => void;
    onReconnecting?: () => void;
    onReconnected?: () => void;
    handshakeTimeoutMs?: number;
    logger?: FeishuSdkLogger;
    loggerLevel?: unknown;
    domain?: string;
  }) => FeishuWsClient;
  generateChallenge(
    payload: unknown,
    options: { encryptKey: string },
  ): { isChallenge: boolean; challenge: unknown };
}
