import {Platform} from "react-native";
import {requireOptionalNativeModule} from "expo-modules-core";
import {
  tdlibAvailable,tdlibAccountState,initializeTelegramAccount,
  completeTelegramAuthorization,logOutTelegramAccount,cancelTelegramAuthorization,normalizeTelegramPhone,
  safeTelegramAccountState,closeTelegramAccount,forgetTelegramAccount,
} from "../account";
import {localMemorySessionUnlocked} from "../../local-memory/storage";
import {loadTelegramApiCredentials,loadOrCreateTdlibDbKey,clearTelegramAuthorized,wasTelegramAuthorized} from "../settings";
import {bundledTelegramApiCredentials} from "../bundled-api";
jest.mock("expo-modules-core",()=>({...jest.requireActual("expo-modules-core"),requireOptionalNativeModule:jest.fn()}));
jest.mock("../../local-memory/storage",()=>({localMemorySessionUnlocked:jest.fn()}));
jest.mock("../bundled-api",()=>({bundledTelegramApiCredentials:jest.fn()}));
jest.mock("../settings",()=>({
  loadTelegramApiCredentials:jest.fn(),loadOrCreateTdlibDbKey:jest.fn(),clearTelegramAuthorized:jest.fn(),wasTelegramAuthorized:jest.fn(),
}));
const native={
  isAvailable:jest.fn(),authorizationState:jest.fn(),initialize:jest.fn(),
  submitPhone:jest.fn(),submitCode:jest.fn(),submitPassword:jest.fn(),
  submitEmail:jest.fn(),submitEmailCode:jest.fn(),cancelAuthorization:jest.fn(),logOut:jest.fn(),close:jest.fn(),
};
beforeEach(()=>{
  jest.clearAllMocks();
  (Platform as any).OS="android";
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  (bundledTelegramApiCredentials as jest.Mock).mockReturnValue(null);
  (loadTelegramApiCredentials as jest.Mock).mockResolvedValue({apiId:12345,apiHash:"a".repeat(32)});
  (loadOrCreateTdlibDbKey as jest.Mock).mockResolvedValue("k".repeat(44));
  native.isAvailable.mockReturnValue(true);
  native.authorizationState.mockReturnValue("authorizationStateWaitPhoneNumber");
  native.initialize.mockResolvedValue("authorizationStateWaitPhoneNumber");
  native.submitPhone.mockResolvedValue("authorizationStateWaitCode");
  native.submitCode.mockResolvedValue("authorizationStateReady");
  native.submitPassword.mockResolvedValue("authorizationStateReady");
  native.submitEmail.mockResolvedValue("authorizationStateWaitEmailCode");
  native.submitEmailCode.mockResolvedValue("authorizationStateReady");
  native.cancelAuthorization.mockResolvedValue("authorizationStateLoggingOut");
  native.logOut.mockResolvedValue("authorizationStateLoggingOut");
  native.close.mockResolvedValue("authorizationStateClosed");
});
test("the missing native binary never reads account API secrets or creates TDLib key",async()=>{
  native.isAvailable.mockReturnValue(false);
  expect(tdlibAvailable()).toBe(false);
  await expect(initializeTelegramAccount("guest")).rejects.toThrow("telegram_tdlib_binary_missing");
  expect(loadTelegramApiCredentials).not.toHaveBeenCalled();
  expect(loadOrCreateTdlibDbKey).not.toHaveBeenCalled();
  expect(native.initialize).not.toHaveBeenCalled();
});
test("AppLock prevents all authorization network and secret handling",async()=>{
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
  await expect(initializeTelegramAccount("guest")).rejects.toThrow("telegram_app_locked");
  await expect(completeTelegramAuthorization("code","12345")).rejects.toThrow("telegram_app_locked");
  await expect(logOutTelegramAccount("guest")).rejects.toThrow("telegram_app_locked");
  await expect(cancelTelegramAuthorization("guest")).rejects.toThrow("telegram_app_locked");
  await expect(forgetTelegramAccount("guest")).rejects.toThrow("telegram_app_locked");
  expect(native.initialize).not.toHaveBeenCalled();
  expect(native.submitCode).not.toHaveBeenCalled();
});
test("starts scoped session with per-profile API and device-bound database key",async()=>{
  expect(await initializeTelegramAccount("guest")).toBe("authorizationStateWaitPhoneNumber");
  expect(native.initialize).toHaveBeenCalledWith("guest",12345,"a".repeat(32),"k".repeat(44),expect.any(String));
  expect(tdlibAccountState()).toBe("authorizationStateWaitPhoneNumber");
  expect(await completeTelegramAuthorization("phone","+79161234567")).toBe("authorizationStateWaitCode");
  expect(await completeTelegramAuthorization("code","12345")).toBe("authorizationStateReady");
  expect(native.submitCode).toHaveBeenCalledWith("12345");
  expect(await logOutTelegramAccount("guest")).toBe("authorizationStateLoggingOut");
  expect(clearTelegramAuthorized).toHaveBeenCalledWith("guest");
  expect(await closeTelegramAccount()).toBe("authorizationStateClosed");
});
test("arbitrary unknown upstream states are never reported as logged in",()=>{
  native.authorizationState.mockReturnValue("malicious_other_state");
  expect(tdlibAccountState()).toBe("unsupported_state");
  expect(safeTelegramAccountState(undefined)).toBe("unsupported_state");
  expect(safeTelegramAccountState("authorizationStateReady")).toBe("authorizationStateReady");
});

test("normalizes Russian domestic and formatted international phone numbers",()=>{
  expect(normalizeTelegramPhone("8 (916) 123-45-67")).toBe("+79161234567");
  expect(normalizeTelegramPhone("79161234567")).toBe("+79161234567");
  expect(normalizeTelegramPhone("+7 (916) 123 45 67")).toBe("+79161234567");
  expect(normalizeTelegramPhone("garbage")).toBe("garbage");
});
test("authorization input is trimmed except password, and cancel clears resume permission",async()=>{
  await completeTelegramAuthorization("phone","8 (916) 123-45-67");
  expect(native.submitPhone).toHaveBeenCalledWith("+79161234567");
  await completeTelegramAuthorization("code"," 12345 ");
  expect(native.submitCode).toHaveBeenCalledWith("12345");
  await completeTelegramAuthorization("email"," test@example.com ");
  expect(native.submitEmail).toHaveBeenCalledWith("test@example.com");
  await completeTelegramAuthorization("password"," secret ");
  expect(native.submitPassword).toHaveBeenCalledWith(" secret ");
  expect(await cancelTelegramAuthorization("guest")).toBe("authorizationStateLoggingOut");
  expect(native.cancelAuthorization).toHaveBeenCalledTimes(1);
  expect(clearTelegramAuthorized).toHaveBeenCalledWith("guest");
});

test("shared PersAI app identity takes priority over legacy per-profile API, no per-user key required",async()=>{
  (bundledTelegramApiCredentials as jest.Mock).mockReturnValue({
    apiId:987654,apiHash:"b".repeat(32),
  });
  (loadTelegramApiCredentials as jest.Mock).mockResolvedValue(null);
  expect(await initializeTelegramAccount("guest")).toBe("authorizationStateWaitPhoneNumber");
  expect(native.initialize).toHaveBeenCalledWith(
    "guest",987654,"b".repeat(32),"k".repeat(44),expect.any(String));
  expect(loadTelegramApiCredentials).not.toHaveBeenCalled();
});

describe("forgetting the account",()=>{
  let state:string,emit:(state:string)=>void;
  beforeEach(()=>{
    const listeners=new Set<(v:{state:string})=>void>();
    (native as any).addListener=(_event:string,fn:(v:{state:string})=>void)=>{listeners.add(fn);return {remove:()=>listeners.delete(fn)};};
    state="offline";
    emit=next=>{state=next;listeners.forEach(fn=>fn({state:next}));};
    native.authorizationState.mockImplementation(()=>state);
    native.initialize.mockImplementation(async()=>{state="starting";setTimeout(()=>emit("authorizationStateReady"),5);return state;});
    native.logOut.mockImplementation(async()=>{setTimeout(()=>emit("authorizationStateClosed"),5);return "authorizationStateLoggingOut";});
  });
  afterEach(()=>{delete (native as any).addListener;jest.useRealTimers();});
  test("a device that never logged in needs no network",async()=>{
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(false);
    await forgetTelegramAccount("guest");
    expect(native.initialize).not.toHaveBeenCalled();
  });
  test("a saved session is opened, logged out and awaited until it is closed",async()=>{
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(true);
    await forgetTelegramAccount("guest");
    expect(native.logOut).toHaveBeenCalledTimes(1);
    expect(state).toBe("authorizationStateClosed");
  });
  test("an unfinished login is cancelled",async()=>{
    state="authorizationStateWaitCode";
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(false);
    native.cancelAuthorization.mockImplementation(async()=>{emit("authorizationStateClosed");return state;});
    await forgetTelegramAccount("guest");
    expect(native.cancelAuthorization).toHaveBeenCalledTimes(1);
    expect(native.logOut).not.toHaveBeenCalled();
  });
  test("without an answer the logout is a failure and the login marker stays",async()=>{
    jest.useFakeTimers();
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(true);
    native.initialize.mockResolvedValue("starting");
    const result=expect(forgetTelegramAccount("guest")).rejects.toThrow("tdlib_request_timeout");
    await jest.advanceTimersByTimeAsync(25_000);
    await result;
    expect(clearTelegramAuthorized).not.toHaveBeenCalled();
  });
  test("a logout acknowledgement without Closed cannot make the next reset report success",async()=>{
    jest.useFakeTimers();
    state="authorizationStateReady";
    let marked=true;
    (wasTelegramAuthorized as jest.Mock).mockImplementation(async()=>marked);
    (clearTelegramAuthorized as jest.Mock).mockImplementation(async()=>{marked=false;});
    native.logOut.mockImplementation(async()=>{emit("authorizationStateLoggingOut");return state;});
    for(let i=0;i<2;i++){
      const result=expect(forgetTelegramAccount("guest")).rejects.toThrow("tdlib_request_timeout");
      await jest.advanceTimersByTimeAsync(25_000);
      await result;
    }
    expect(marked).toBe(true);
    const retry=forgetTelegramAccount("guest");
    await jest.advanceTimersByTimeAsync(10);
    emit("authorizationStateClosed");
    await retry;
    expect(marked).toBe(false);
    expect(native.logOut).toHaveBeenCalledTimes(1);
  });
  test("closing a suspended account on lock does not prove that it logged out",async()=>{
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(true);
    native.initialize.mockImplementation(async()=>{emit("authorizationStateClosed");return state;});
    await expect(forgetTelegramAccount("guest")).rejects.toThrow("tdlib_logout_unconfirmed");
    expect(clearTelegramAuthorized).not.toHaveBeenCalled();
  });
  test("an unfinished login still starting without a marker must also be cancelled",async()=>{
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(false);
    state="starting";
    setTimeout(()=>emit("authorizationStateWaitCode"),5);
    native.cancelAuthorization.mockImplementation(async()=>{emit("authorizationStateClosed");return state;});
    await forgetTelegramAccount("guest");
    expect(native.cancelAuthorization).toHaveBeenCalledTimes(1);
    expect(native.initialize).not.toHaveBeenCalled();
  });
  test("unlocking again during startup cannot renew an interrupted reset",async()=>{
    (wasTelegramAuthorized as jest.Mock).mockResolvedValue(true);
    let active=true;
    native.initialize.mockImplementation(async()=>{active=false;emit("authorizationStateReady");return state;});
    await expect(forgetTelegramAccount("guest",()=>{
      if(!active)throw new Error("application_locked");
    })).rejects.toThrow("application_locked");
    expect(native.logOut).not.toHaveBeenCalled();
    expect(clearTelegramAuthorized).not.toHaveBeenCalled();
  });
});
