#import <Foundation/Foundation.h>

@interface RgbLibSwiftHelper : NSObject
+ (NSDictionary *)execute:(NSString *)operation params:(NSDictionary *)params;
@end

static id call(NSString *operation, NSDictionary *params) {
  NSDictionary *response = [RgbLibSwiftHelper execute:operation params:params];
  if (!response || response[@"error"]) {
    fprintf(stderr, "UniFFI smoke failed: %s (%s)\n", operation.UTF8String,
      [response[@"error"][@"code"] UTF8String] ?: "no response");
    exit(1);
  }
  return response[@"result"];
}
static void check(BOOL value, const char *message) {
  if (!value) { fprintf(stderr, "%s\n", message); exit(1); }
}
int main(void) {
  @autoreleasepool {
    NSDictionary *runtime = call(@"getRuntimeInfo", @{});
    check([runtime[@"bridgeVersion"] isEqual:@12], "Wrong bridge version");
    // Read from the framework's copy of the release version.json.
    check([runtime[@"sourceRevision"] length] == 40 && [runtime[@"version"] length] > 0, "Missing artifact provenance");

    NSString *base = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    NSString *root = [base stringByAppendingPathComponent:@"source"];

    // Keys rgb-lib rejects must not leave a profile behind: the same directory
    // then opens with the right mnemonic.
    NSString *badKeysDir = [base stringByAppendingPathComponent:@"rejected-keys"];
    NSDictionary *badKeys = [RgbLibSwiftHelper execute:@"openWallet" params:@{
      @"dataDir":badKeysDir, @"network":@"regtest", @"witnessVersion":@"taproot",
      @"accountXpubVanilla":@"tpubNotAValidKey", @"accountXpubColored":@"tpubNotAValidKey",
      @"masterFingerprint":@"abcdef12", @"maxAllocationsPerUtxo":@5, @"reuseAddresses":@NO, @"reuseColoredAddresses":@NO, @"supportedSchemas":@[@"Nia",@"Uda",@"Cfa",@"Ifa",@"Bfa"], @"allowRecklessSchemas":@NO
    }];
    check(badKeys[@"error"] != nil, "Invalid public keys opened a wallet");
    NSArray *left = [NSFileManager.defaultManager contentsOfDirectoryAtPath:badKeysDir error:nil];
    check(![left containsObject:@"rgb-sdk-profile.json"], "Rejected keys left a wallet profile");
    NSString *recovered = call(@"openWallet", @{
      @"dataDir":badKeysDir, @"network":@"regtest", @"witnessVersion":@"taproot",
      @"mnemonic":@"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      @"maxAllocationsPerUtxo":@5, @"reuseAddresses":@NO, @"reuseColoredAddresses":@NO, @"supportedSchemas":@[@"Nia",@"Uda",@"Cfa",@"Ifa",@"Bfa"], @"allowRecklessSchemas":@NO
    });
    call(@"closeWallet", @{@"handle":recovered});
    NSMutableDictionary *params = [@{
      @"dataDir":root, @"network":@"regtest", @"witnessVersion":@"taproot",
      @"mnemonic":@"abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      @"maxAllocationsPerUtxo":@5, @"reuseAddresses":@YES, @"reuseColoredAddresses":@NO, @"supportedSchemas":@[@"Nia",@"Uda",@"Cfa",@"Ifa",@"Bfa"], @"allowRecklessSchemas":@NO
    } mutableCopy];
    NSString *handle = call(@"openWallet", params);
    NSDictionary *identity = call(@"getWalletIdentity", @{@"handle":handle});
    NSString *address = call(@"getAddress", @{@"handle":handle});
    check([address hasPrefix:@"bcrt1p"], "Wrong address type");
    NSDictionary *busy = [RgbLibSwiftHelper execute:@"openWallet" params:params];
    check([busy[@"error"][@"code"] isEqual:@"WALLET_STORAGE_IN_USE"], "Storage lease did not reject a second wallet");
    check([call(@"listAssets", @{@"handle":handle, @"filterAssetSchemas":@[]}) count] == 0, "Unexpected assets");
    check([call(@"listAssets", @{@"handle":handle, @"filterAssetSchemas":@[@"Cfa", @"Uda"]}) count] == 0, "Schema filter returned assets");
    check([[RgbLibSwiftHelper execute:@"listAssets" params:@{@"handle":handle, @"filterAssetSchemas":@[@"Rgb20"]}][@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "Unknown schema filter was accepted");
    NSDictionary *noMetadata = [RgbLibSwiftHelper execute:@"getAssetMetadata" params:@{@"handle":handle, @"assetId":@"rgb:smoke-asset"}];
    check([noMetadata[@"error"][@"code"] isEqual:@"RGB_LIB_AssetNotFound"], "Unknown asset metadata did not map to RGB_LIB_AssetNotFound");
    check([call(@"deleteTransfers", @{@"handle":handle, @"batchTransferIdx":NSNull.null, @"noAssetOnly":@NO}) isEqual:@NO], "deleteTransfers changed an empty wallet");
    check([call(@"listPendingVanillaTxs", @{@"handle":handle}) count] == 0, "Unexpected pending vanilla transactions");
    NSDictionary *notPending = [RgbLibSwiftHelper execute:@"abortPendingVanillaTx" params:@{@"handle":handle, @"txid":[@"" stringByPaddingToLength:64 withString:@"ab" startingAtIndex:0]}];
    check([notPending[@"error"][@"code"] isEqual:@"RGB_LIB_CannotAbortPendingVanillaTx"], "Unknown pending transaction did not map to RGB_LIB_CannotAbortPendingVanillaTx");
    NSDictionary *missing = [RgbLibSwiftHelper execute:@"getAssetBalance" params:@{@"handle":handle, @"assetId":@"rgb:smoke-asset"}];
    check([missing[@"error"][@"code"] isEqual:@"RGB_LIB_AssetNotFound"], "Unknown asset did not map to RGB_LIB_AssetNotFound");
    NSDictionary *balance = call(@"getBtcBalance", @{@"handle":handle, @"skipSync":@YES});
    check([balance[@"vanilla"][@"settled"] isEqual:@"0"], "Balance lost decimal encoding");

    NSString *expiry = [NSString stringWithFormat:@"%llu", (unsigned long long)NSDate.date.timeIntervalSince1970 + 86400];
    NSDictionary *receive = call(@"receive", @{
      @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":@"9007199254740993", @"expirationTimestamp":expiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
    });
    NSString *nftExpiry = [NSString stringWithFormat:@"%llu", (unsigned long long)NSDate.date.timeIntervalSince1970 + 86400];
    // rgb-lib only accepts an amount without a schema, so this proves the kind reached it.
    NSDictionary *nft = [RgbLibSwiftHelper execute:@"receive" params:@{
      @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":NSNull.null, @"expirationTimestamp":nftExpiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever", @"assignmentKind":@"NonFungible"
    }];
    check([nft[@"error"][@"code"] isEqual:@"RGB_LIB_InvalidAssignment"], "assignmentKind did not reach rgb-lib");
    NSDictionary *noAmount = [RgbLibSwiftHelper execute:@"receive" params:@{
      @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":NSNull.null, @"expirationTimestamp":nftExpiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever", @"assignmentKind":@"Fungible"
    }];
    check([noAmount[@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "Fungible receive without amount was accepted");
    // rgb-lib 0.3.0-beta.8: a witness receive reports its address. Each option reaches
    // rgb-lib: offline (no endpoint) it refuses a quota above 1, a reused address and a
    // checking policy without an amount with its own errors, and keeps the encryption.
    check([receive[@"address"] isKindOfClass:NSString.class], "Witness receive has no address");
    NSDictionary *(^receiveError)(NSDictionary *) = ^NSDictionary *(NSDictionary *values) {
      NSMutableDictionary *p = [@{
        @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
        @"amount":@"5", @"expirationTimestamp":expiry,
        @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
      } mutableCopy];
      [p addEntriesFromDictionary:values];
      return [RgbLibSwiftHelper execute:@"receive" params:p][@"error"];
    };
    check([receiveError(@{@"quota":@2})[@"code"] isEqual:@"RGB_LIB_InvalidQuota"], "quota did not reach rgb-lib");
    check([receiveError(@{@"address":receive[@"address"]})[@"code"] isEqual:@"RGB_LIB_UnsupportedAddressReuse"], "address did not reach rgb-lib");
    check([receiveError(@{@"amount":NSNull.null, @"receiveAmountPolicy":@"Exact"})[@"code"] isEqual:@"RGB_LIB_NoReceiveAmount"], "receiveAmountPolicy did not reach rgb-lib");
    check([receiveError(@{@"witness":@NO, @"address":receive[@"address"]})[@"code"] isEqual:@"INVALID_CONFIG"], "A blind receive accepted an address");
    NSDictionary *optional = call(@"receive", @{
      @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":@"5", @"expirationTimestamp":expiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"AtLeast",
      @"encryption":@"Optional", @"quota":@1
    });
    check([call(@"decodeInvoice", @{@"handle":handle, @"invoice":optional[@"invoice"]})[@"encryption"] isEqual:@"Optional"], "Receive encryption did not reach rgb-lib");
    NSDictionary *unknownExport = [RgbLibSwiftHelper execute:@"exportContract" params:@{@"handle":handle, @"assetId":@"rgb:unknown"}];
    check(unknownExport[@"error"] != nil, "exportContract of an unknown asset succeeded");
    NSDictionary *badImport = [RgbLibSwiftHelper execute:@"importContract" params:@{@"handle":handle, @"contract":@"AQID", @"media":@[]}];
    check([badImport[@"error"][@"code"] isEqual:@"RGB_LIB_InvalidContract"], "importContract accepted a file that is not a contract");
    // rgb-lib 0.3.0-beta.8 methods that need no network.
    NSDictionary *descriptors = call(@"getDescriptors", @{@"handle":handle});
    check([descriptors[@"colored"] length] > 0 && [descriptors[@"vanilla"] length] > 0, "getDescriptors returned no descriptors");
    NSDictionary *badPsbt = [RgbLibSwiftHelper execute:@"inspectPsbt" params:@{@"handle":handle, @"psbt":@"AQID"}];
    check([badPsbt[@"error"][@"code"] hasPrefix:@"RGB_LIB_"], "inspectPsbt accepted a PSBT that is not one");
    NSDictionary *badConsignment = [RgbLibSwiftHelper execute:@"inspectConsignment" params:@{@"consignment":@"AQID", @"bundleFilter":@"Terminals", @"witnessTxid":NSNull.null}];
    check([badConsignment[@"error"][@"code"] hasPrefix:@"RGB_LIB_"], "inspectConsignment accepted a file that is not a consignment");
    NSDictionary *badFilter = [RgbLibSwiftHelper execute:@"inspectConsignment" params:@{@"consignment":@"AQID", @"bundleFilter":@"Nope", @"witnessTxid":NSNull.null}];
    check([badFilter[@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "inspectConsignment accepted an unknown bundle filter");
    // Issuing needs UTXOs, so offline the call reaches rgb-lib's allocation check.
    NSDictionary *bfa = [RgbLibSwiftHelper execute:@"issueAssetBfa" params:@{
      @"handle":handle, @"ticker":@"BFA", @"name":@"Bridged", @"precision":@2, @"mintRights":@1,
      @"chainId":@"18446744073709551615", @"contractAddress":@"0x00000000000000000000000000000000000000aa",
      @"rejectListAddress":NSNull.null, @"linkRight":@NO, @"linkedFromContract":NSNull.null, @"skipContractChecks":@NO
    }];
    check([bfa[@"error"][@"code"] isEqual:@"RGB_LIB_InsufficientAllocationSlots"], "issueAssetBfa did not reach rgb-lib");
    NSDictionary *badChain = [RgbLibSwiftHelper execute:@"issueAssetBfa" params:@{
      @"handle":handle, @"ticker":@"BFA", @"name":@"Bridged", @"precision":@2, @"mintRights":@1,
      @"chainId":@"18446744073709551616", @"contractAddress":@"0x00000000000000000000000000000000000000aa",
      @"rejectListAddress":NSNull.null, @"linkRight":@NO, @"linkedFromContract":NSNull.null, @"skipContractChecks":@NO
    }];
    check([badChain[@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "issueAssetBfa accepted a chain ID above u64");
    NSDictionary *badOob = [RgbLibSwiftHelper execute:@"provideOutOfBandAck" params:@{@"handle":handle, @"recipientId":@"unknown"}];
    check([badOob[@"error"][@"code"] isEqual:@"WALLET_OFFLINE"], "provideOutOfBandAck did not need a connection");
    NSDictionary *invoice = call(@"decodeInvoice", @{@"handle":handle, @"invoice":receive[@"invoice"]});
    check([invoice[@"assignment"][@"amount"] isEqual:@"9007199254740993"], "Invoice amount was rounded");
    check([invoice[@"encryption"] isEqual:@"Required"], "Invoice encryption changed");
    check([invoice[@"publicKey"] isEqual:receive[@"publicKey"]], "Invoice public key changed");
    check([invoice[@"expirationTimestamp"] isEqual:expiry], "Invoice expiry changed");
    NSArray *history = call(@"listTransfers", @{@"handle":handle, @"assetId":NSNull.null, @"txid":NSNull.null});
    check(history.count == 2, "Receives are missing from history");
    check([history[0][@"requestedAssignment"][@"amount"] isEqual:@"9007199254740993"], "History amount was rounded");
    check([history[0][@"expiration"] isEqual:expiry], "History expiry changed");
    // send validates the invoice before going online, so nothing can be broadcast.
    NSDictionary *sendParams = @{
      @"handle":handle, @"assetId":@"rgb:smoke-asset", @"amount":NSNull.null,
      @"witnessAmountSat":NSNull.null, @"witnessBlinding":NSNull.null, @"donation":@NO,
      @"feeRate":@"2", @"minConfirmations":@1, @"skipSync":@YES,
      @"senderTransportEndpoint":@"rpc://localhost:3000/json-rpc"
    };
    NSDictionary *(^rejected)(NSDictionary *) = ^NSDictionary *(NSDictionary *values) {
      NSMutableDictionary *p = [sendParams mutableCopy];
      [p addEntriesFromDictionary:values];
      NSDictionary *error = [RgbLibSwiftHelper execute:@"send" params:p][@"error"];
      check([error[@"code"] isEqual:@"INVALID_PARAMS"], "send did not reject an invalid invoice as INVALID_PARAMS");
      return error;
    };
    check([rejected(@{@"invoice":receive[@"invoice"], @"amount":@"1"})[@"message"] isEqual:@"Amount override does not match invoice"], "send accepted a conflicting amount override");
    NSString *soon = [NSString stringWithFormat:@"%llu", (unsigned long long)NSDate.date.timeIntervalSince1970 + 300];
    NSDictionary *expiring = call(@"receive", @{
      @"handle":handle, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":@"5", @"expirationTimestamp":soon,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
    });
    check([rejected(@{@"invoice":expiring[@"invoice"]})[@"message"] isEqual:@"Invoice expires too soon"], "send accepted an invoice expiring within 900 seconds");

    // The identity reports the address reuse flags rgb-lib keeps for the wallet.
    check([identity[@"reuseAddresses"] isEqual:@YES] && [identity[@"reuseColoredAddresses"] isEqual:@NO], "Identity has other reuse flags");
    // Batch begin: two recipients of one asset and one of another reach rgb-lib's
    // sendBegin, which needs a connection (the smoke is offline). A blank invoice
    // needs an amount; a recipient twice is refused before that.
    NSDictionary *(^blank)(void) = ^NSDictionary *(void) {
      return call(@"receive", @{
        @"handle":handle, @"witness":@YES, @"assetId":NSNull.null, @"amount":NSNull.null,
        @"expirationTimestamp":expiry, @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
      });
    };
    NSDictionary *b1 = blank(), *b2 = blank(), *b3 = blank();
    check([call(@"decodeInvoice", @{@"handle":handle, @"invoice":b1[@"invoice"]})[@"assignment"][@"type"] isEqual:@"Any"], "A receive without amount is not a blank invoice");
    NSDictionary *(^batchBegin)(NSArray *, NSArray *, NSArray *) = ^NSDictionary *(NSArray *invoices, NSArray *assets, NSArray *amounts) {
      NSMutableArray *none = [NSMutableArray array];
      for (NSUInteger i = 0; i < invoices.count; i++) [none addObject:@""];
      return [RgbLibSwiftHelper execute:@"sendBatchBegin" params:@{
        @"handle":handle, @"invoices":invoices, @"assetIds":assets, @"amounts":amounts,
        @"witnessAmountsSat":none, @"witnessBlindings":none, @"donation":@NO, @"feeRate":@"2",
        @"minConfirmations":@1, @"expirationTimestamp":@"", @"senderTransportEndpoint":@"rpc://localhost:3000/json-rpc"
      }][@"error"];
    };
    NSArray *three = @[b1[@"invoice"], b2[@"invoice"], b3[@"invoice"]];
    check([batchBegin(three, @[@"rgb:smoke-a", @"rgb:smoke-a", @"rgb:smoke-b"], @[@"1", @"2", @"3"])[@"code"] isEqual:@"WALLET_OFFLINE"], "A batch of two assets did not reach sendBatchBegin");
    NSDictionary *blankNoAmount = batchBegin(three, @[@"rgb:smoke-a", @"rgb:smoke-a", @"rgb:smoke-b"], @[@"1", @"", @"3"]);
    check([blankNoAmount[@"code"] isEqual:@"INVALID_PARAMS"] && [blankNoAmount[@"message"] isEqual:@"Amount is required"], "A blank invoice was sent without amount");
    NSDictionary *twice = batchBegin(@[b1[@"invoice"], b1[@"invoice"]], @[@"rgb:smoke-a", @"rgb:smoke-a"], @[@"1", @"1"]);
    check([twice[@"code"] isEqual:@"INVALID_PARAMS"] && [twice[@"message"] isEqual:@"Duplicate recipient"], "A batch sent one recipient twice");
    check([[RgbLibSwiftHelper execute:@"drainToBegin" params:@{@"handle":handle, @"address":address, @"feeRate":@"2"}][@"error"][@"code"] isEqual:@"WALLET_OFFLINE"], "drainToBegin did not need a connection");
    check([[RgbLibSwiftHelper execute:@"refresh" params:@{@"handle":handle, @"assetId":NSNull.null, @"incomingStatuses":@[@"WaitingCounterparty", @"WaitingSafeHeight"], @"outgoingStatuses":@[@"WaitingBroadcast", @"WaitingConfirmations"], @"skipSync":@YES}][@"error"][@"code"] isEqual:@"WALLET_OFFLINE"], "refresh with a filter did not need a connection");
    NSMutableDictionary *signetParams = [params mutableCopy];
    signetParams[@"dataDir"] = [base stringByAppendingPathComponent:@"signet"];
    signetParams[@"network"] = @"signet";
    NSString *signet = call(@"openWallet", signetParams);
    NSDictionary *foreign = call(@"receive", @{
      @"handle":signet, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":@"5", @"expirationTimestamp":expiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
    });
    // JS maps the public "utexo" deployment to native "signet" before openWallet.
    check([foreign[@"invoice"] containsString:@"/sb:"], "Standard signet invoice must use sb, not sbc");
    check([call(@"decodeInvoice", @{@"handle":signet, @"invoice":foreign[@"invoice"]})[@"network"] isEqual:@"signet"], "Signet invoice decoded as another network");
    call(@"closeWallet", @{@"handle":signet});
    // signet_custom is rgb-lib's SignetCustom: sbc invoices, which the bridge names "utexo".
    NSMutableDictionary *customParams = [params mutableCopy];
    customParams[@"dataDir"] = [base stringByAppendingPathComponent:@"signet-custom"];
    customParams[@"network"] = @"signet_custom";
    NSString *custom = call(@"openWallet", customParams);
    NSDictionary *customIdentity = call(@"getWalletIdentity", @{@"handle":custom});
    check([customIdentity[@"network"] isEqual:@"signet_custom"], "Custom signet identity has another network");
    check([call(@"getAddress", @{@"handle":custom}) hasPrefix:@"tb1"], "Custom signet address must be tb1");
    NSDictionary *customReceive = call(@"receive", @{
      @"handle":custom, @"witness":@YES, @"assetId":NSNull.null,
      @"amount":@"5", @"expirationTimestamp":expiry,
      @"transportEndpoints":@[], @"minConfirmations":@1, @"receiveAmountPolicy":@"Whatever"
    });
    check([customReceive[@"invoice"] containsString:@"/sbc:"], "Custom signet invoice must use sbc");
    check([call(@"decodeInvoice", @{@"handle":custom, @"invoice":customReceive[@"invoice"]})[@"network"] isEqual:@"utexo"], "Custom signet invoice decoded as another network");
    NSMutableDictionary *customSend = [sendParams mutableCopy];
    [customSend addEntriesFromDictionary:@{@"handle":custom, @"invoice":foreign[@"invoice"], @"amount":@"5"}];
    check([[RgbLibSwiftHelper execute:@"send" params:customSend][@"error"][@"message"] isEqual:@"Invoice network does not match wallet"], "Custom signet wallet accepted a signet invoice");
    call(@"closeWallet", @{@"handle":custom});
    custom = call(@"openWallet", customParams);
    check([customIdentity isEqual:call(@"getWalletIdentity", @{@"handle":custom})], "Custom signet identity changed on reopen");
    call(@"closeWallet", @{@"handle":custom});
    customParams[@"network"] = @"signet";
    check([[RgbLibSwiftHelper execute:@"openWallet" params:customParams][@"error"][@"code"] isEqual:@"WALLET_PROFILE_MISMATCH"], "Custom signet storage was reused on standard signet");
    // The same from a standard signet wallet (what the SDK's utexo opens).
    signet = call(@"openWallet", signetParams);
    [customSend addEntriesFromDictionary:@{@"handle":signet, @"invoice":customReceive[@"invoice"]}];
    check([[RgbLibSwiftHelper execute:@"send" params:customSend][@"error"][@"message"] isEqual:@"Invoice network does not match wallet"], "Signet wallet accepted a custom signet invoice");
    call(@"closeWallet", @{@"handle":signet});
    // Old custom-signet profiles must not be silently reopened on standard signet.
    NSMutableDictionary *legacyUtexoParams = [params mutableCopy];
    legacyUtexoParams[@"dataDir"] = [base stringByAppendingPathComponent:@"legacy-utexo"];
    legacyUtexoParams[@"network"] = @"utexo";
    NSString *legacyUtexo = call(@"openWallet", legacyUtexoParams);
    call(@"closeWallet", @{@"handle":legacyUtexo});
    legacyUtexoParams[@"network"] = @"signet";
    check([[RgbLibSwiftHelper execute:@"openWallet" params:legacyUtexoParams][@"error"][@"code"] isEqual:@"WALLET_PROFILE_MISMATCH"], "Custom signet storage was silently reused on standard signet");
    check([rejected(@{@"invoice":foreign[@"invoice"], @"amount":@"5"})[@"message"] isEqual:@"Invoice network does not match wallet"], "send accepted an invoice for another network");
    // What only the backup holds: this wallet's transfers (its receives).
    NSUInteger transferCount = [call(@"listTransfers", @{@"handle":handle, @"assetId":NSNull.null, @"txid":NSNull.null}) count];
    check(transferCount >= 5, "The receives are missing from history");
    NSString *backup = [base stringByAppendingPathComponent:@"backup.rgb"];
    call(@"backup", @{@"handle":handle, @"backupPath":backup, @"password":@"smoke-test-password"});
    // exportBackup returns the same encrypted backup as bytes (base64) and leaves no temporary file.
    NSString *exported = call(@"exportBackup", @{@"handle":handle, @"password":@"smoke-test-password"});
    NSData *exportedBytes = [[NSData alloc] initWithBase64EncodedString:exported options:0];
    check(exportedBytes.length > 0, "exportBackup returned no bytes");
    NSString *byteBackup = [base stringByAppendingPathComponent:@"byte-backup.rgb"];
    [exportedBytes writeToFile:byteBackup atomically:YES];
    NSArray *leftovers = [[NSFileManager.defaultManager contentsOfDirectoryAtPath:NSTemporaryDirectory() error:nil] filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF BEGINSWITH 'rgb-backup-'"]];
    check(leftovers.count == 0, "exportBackup left a temporary backup directory");
    call(@"closeWallet", @{@"handle":handle});
    handle = call(@"openWallet", params);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Identity changed on reopen");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "The reused address changed on reopen");
    call(@"closeWallet", @{@"handle":handle});
    // Omitted reuse flags open with the wallet's own (core U1); a given one is strict and
    // rgb-lib refuses it before it changes anything, so the next open works (core U3).
    NSMutableDictionary *adopt = [params mutableCopy];
    [adopt removeObjectForKey:@"reuseAddresses"];
    adopt[@"reuseColoredAddresses"] = NSNull.null;
    handle = call(@"openWallet", adopt);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Omitted reuse flags did not adopt the wallet's");
    call(@"closeWallet", @{@"handle":handle});
    NSMutableDictionary *strict = [params mutableCopy];
    strict[@"reuseAddresses"] = @NO;
    NSDictionary *settingError = [RgbLibSwiftHelper execute:@"openWallet" params:strict][@"error"];
    check([settingError[@"code"] isEqual:@"RGB_LIB_WalletSettingMismatch"], "A reuse flag other than the wallet's was accepted");
    NSDictionary *setting = [NSJSONSerialization JSONObjectWithData:[settingError[@"message"] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    check([setting isEqual:@{@"setting":@"address_reuse_vanilla", @"expected":@"true", @"provided":@"false"}], "WalletSettingMismatch lost its fields");
    handle = call(@"openWallet", params);
    call(@"closeWallet", @{@"handle":handle});
    params[@"network"] = @"signet";
    NSDictionary *mismatch = [RgbLibSwiftHelper execute:@"openWallet" params:params];
    check([mismatch[@"error"][@"code"] isEqual:@"WALLET_PROFILE_MISMATCH"], "Profile mismatch was accepted");
    params[@"network"] = @"regtest";

    // RGB Lib never opens or restores into another engine's storage. The RLN
    // side of this check (RLN refusing RGB Lib storage) runs in the combined app.
    NSFileManager *fm = NSFileManager.defaultManager;
    NSString *rln = [base stringByAppendingPathComponent:@"rln"];
    [fm createDirectoryAtPath:rln withIntermediateDirectories:YES attributes:nil error:nil];
    [@"rln" writeToFile:[rln stringByAppendingPathComponent:@".rln-sdk-profile"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
    NSMutableDictionary *rlnParams = [params mutableCopy];
    rlnParams[@"dataDir"] = rln;
    NSDictionary *crossOpen = [RgbLibSwiftHelper execute:@"openWallet" params:rlnParams];
    check([crossOpen[@"error"][@"code"] isEqual:@"WALLET_STORAGE_NOT_EMPTY"], "RGB Lib opened RLN storage");
    NSDictionary *crossRestore = [RgbLibSwiftHelper execute:@"restoreBackup" params:@{@"dataDir":rln, @"backupPath":backup, @"password":@"smoke-test-password"}];
    check([crossRestore[@"error"][@"code"] isEqual:@"WALLET_STORAGE_NOT_EMPTY"], "RGB Lib restored into RLN storage");

    NSString *restored = [base stringByAppendingPathComponent:@"restored"];
    NSDictionary *wrongPassword = [RgbLibSwiftHelper execute:@"restoreBackup" params:@{@"dataDir":restored, @"backupPath":backup, @"password":@"wrong"}];
    check([wrongPassword[@"error"][@"code"] isEqual:@"RGB_LIB_WrongPassword"], "Wrong backup password did not map to RGB_LIB_WrongPassword");
    call(@"restoreBackup", @{@"dataDir":restored, @"backupPath":backup, @"password":@"smoke-test-password"});
    params[@"dataDir"] = restored;
    handle = call(@"openWallet", params);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Restored identity changed");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Restored address changed");
    check([call(@"listTransfers", @{@"handle":handle, @"assetId":NSNull.null, @"txid":NSNull.null}) count] == transferCount, "The restored wallet lost its transfers");
    call(@"closeWallet", @{@"handle":handle});
    NSString *byteRestored = [base stringByAppendingPathComponent:@"byte-restored"];
    call(@"restoreBackup", @{@"dataDir":byteRestored, @"backupPath":byteBackup, @"password":@"smoke-test-password"});
    params[@"dataDir"] = byteRestored;
    handle = call(@"openWallet", params);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Identity changed after restoring exported bytes");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Address changed after restoring exported bytes");
    check([call(@"listTransfers", @{@"handle":handle, @"assetId":NSNull.null, @"txid":NSNull.null}) count] == transferCount, "The wallet restored from bytes lost its transfers");

    // backupInfo, and restoreBackupBytes replacing the closed wallet (VSS restore).
    NSDictionary *info = call(@"backupInfo", @{@"handle":handle});
    check([info[@"required"] isKindOfClass:NSNumber.class] && [info[@"vssState"] isEqual:NSNull.null], "backupInfo returned unexpected values");
    call(@"setVssState", @{@"handle":handle, @"state":@"known-old"});
    check([call(@"backupInfo", @{@"handle":handle})[@"vssState"] isEqual:@"known-old"], "backupInfo missed the VSS state");
    // A backup made now has this state inside; a restore must not bring it back.
    NSString *withState = call(@"exportBackup", @{@"handle":handle, @"password":@"smoke-test-password"});
    NSString *fingerprint = call(@"getWalletIdentity", @{@"handle":handle})[@"masterFingerprint"];
    // With reuseAddresses every copy has the same address: the VSS state tells the previous
    // wallet ("known-old") from the restored one ("known-new").
    NSDictionary *replace = @{@"backupBase64":exported, @"password":@"smoke-test-password", @"dataDir":byteRestored, @"replaceFingerprint":fingerprint, @"vssState":@"known-new"};
    NSDictionary *inUse = [RgbLibSwiftHelper execute:@"restoreBackupBytes" params:replace];
    check([inUse[@"error"][@"code"] isEqual:@"WALLET_STORAGE_IN_USE"], "A replacing restore ran on an open wallet");
    call(@"closeWallet", @{@"handle":handle});
    NSMutableDictionary *wrongReplace = [replace mutableCopy];
    wrongReplace[@"password"] = @"wrong";
    check([[RgbLibSwiftHelper execute:@"restoreBackupBytes" params:wrongReplace][@"error"][@"code"] isEqual:@"RGB_LIB_WrongPassword"], "Wrong password did not fail the replacing restore");
    NSMutableDictionary *otherWallet = [replace mutableCopy];
    otherWallet[@"replaceFingerprint"] = @"ffffffff";
    check([[RgbLibSwiftHelper execute:@"restoreBackupBytes" params:otherWallet][@"error"][@"code"] isEqual:@"WALLET_PROFILE_MISMATCH"], "Replaced a wallet with another fingerprint");
    handle = call(@"openWallet", params);
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "A failed restore changed the wallet");
    check([call(@"backupInfo", @{@"handle":handle})[@"vssState"] isEqual:@"known-old"], "A failed restore or a reopen changed the VSS state");
    call(@"closeWallet", @{@"handle":handle});

    // A restored wallet that does not open: the previous one comes back.
    NSString *walletDir = [byteRestored stringByAppendingPathComponent:fingerprint];
    NSString *previous = [byteRestored stringByAppendingPathComponent:@".restore-previous"];
    call(@"restoreBackupBytes", replace);
    check([fm fileExistsAtPath:previous], "The previous wallet was not kept until the restored one opens");
    void (^corruptWallet)(void) = ^{
      for (NSString *name in [fm subpathsOfDirectoryAtPath:walletDir error:nil]) {
        NSString *path = [walletDir stringByAppendingPathComponent:name];
        BOOL isDir = NO;
        if ([fm fileExistsAtPath:path isDirectory:&isDir] && !isDir && ![name hasSuffix:@"rgb-sdk-profile.json"])
          [[@"not a database" dataUsingEncoding:NSUTF8StringEncoding] writeToFile:path atomically:YES];
      }
    };
    corruptWallet();
    NSDictionary *rolledBack = [RgbLibSwiftHelper execute:@"openWallet" params:params];
    check([rolledBack[@"error"][@"code"] isEqual:@"RESTORE_ROLLED_BACK"], "A restored wallet that does not open was kept");
    check(![fm fileExistsAtPath:previous], "Rollback left the set-aside directory");
    handle = call(@"openWallet", params);
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Rollback did not bring the previous wallet back");
    check([call(@"backupInfo", @{@"handle":handle})[@"vssState"] isEqual:@"known-old"], "Rollback did not bring the previous VSS state back");
    call(@"closeWallet", @{@"handle":handle});

    // Opens the wallet, checks that it is the previous one, and closes it.
    void (^checkPrevious)(NSString *) = ^(NSString *when) {
      NSString *opened = call(@"openWallet", params);
      check([address isEqual:call(@"getAddress", @{@"handle":opened})], [when stringByAppendingString:@": not the previous wallet"].UTF8String);
      check([call(@"backupInfo", @{@"handle":opened})[@"vssState"] isEqual:@"known-old"], [when stringByAppendingString:@": not the previous VSS state"].UTF8String);
      check(![fm fileExistsAtPath:previous], [when stringByAppendingString:@": the set-aside directory is left"].UTF8String);
      call(@"closeWallet", @{@"handle":opened});
    };

    // The profile cannot be replaced, by the restore or its rollback: the next
    // open puts the previous wallet back.
    NSString *marker = [byteRestored stringByAppendingPathComponent:@"rgb-sdk-profile.json"];
    check([fm setAttributes:@{NSFileImmutable:@YES} ofItemAtPath:marker error:nil], "Cannot lock the profile");
    NSDictionary *unsaved = [RgbLibSwiftHelper execute:@"restoreBackupBytes" params:replace];
    check([fm setAttributes:@{NSFileImmutable:@NO} ofItemAtPath:marker error:nil], "Cannot unlock the profile");
    check(unsaved[@"error"] != nil, "A restore that could not save the profile succeeded");
    checkPrevious(@"After a failed profile write");

    // Killed after the profile was written, before the restored wallet was installed.
    call(@"restoreBackupBytes", replace);
    check([fm removeItemAtPath:walletDir error:nil], "Cannot remove the restored wallet");
    checkPrevious(@"Killed before the install");

    // A directory that cannot be deleted stands in for a kill while deleting:
    // the wallet must already be out of place, not half deleted in it.
    NSString *discarded = [byteRestored stringByAppendingPathComponent:@".restore-discarded"];
    void (^blockDeleting)(void) = ^{
      NSString *blocked = [walletDir stringByAppendingPathComponent:@"blocked"];
      check([fm createDirectoryAtPath:blocked withIntermediateDirectories:NO attributes:nil error:nil]
        && [fm createFileAtPath:[blocked stringByAppendingPathComponent:@"file"] contents:nil attributes:nil]
        && [fm setAttributes:@{NSFilePosixPermissions:@0500} ofItemAtPath:blocked error:nil], "Cannot block deleting");
    };
    void (^unblockDeleting)(void) = ^{
      check([fm fileExistsAtPath:discarded], "Deleting was not blocked");
      for (NSString *name in [fm subpathsOfDirectoryAtPath:discarded error:nil])
        if ([name.lastPathComponent isEqual:@"blocked"])
          [fm setAttributes:@{NSFilePosixPermissions:@0700} ofItemAtPath:[discarded stringByAppendingPathComponent:name] error:nil];
    };
    call(@"restoreBackupBytes", replace);
    corruptWallet();
    blockDeleting();
    check([[RgbLibSwiftHelper execute:@"openWallet" params:params][@"error"][@"code"] isEqual:@"RESTORE_ROLLED_BACK"], "A rollback needs the restored wallet deleted");
    checkPrevious(@"After an interrupted rollback");
    unblockDeleting();
    checkPrevious(@"After the rollback cleanup");
    check(![fm fileExistsAtPath:discarded], "The discarded wallet was not deleted later");

    // The same for the previous wallet, once the restored one opens.
    NSArray *(^keptWallets)(void) = ^{
      return [[fm contentsOfDirectoryAtPath:byteRestored error:nil] filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF BEGINSWITH %@", [fingerprint stringByAppendingString:@".vss-replaced-"]]];
    };
    blockDeleting();
    call(@"restoreBackupBytes", replace);
    NSArray *tmpLeft = [[fm contentsOfDirectoryAtPath:NSTemporaryDirectory() error:nil] filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF BEGINSWITH 'rgb-backup-'"]];
    check(tmpLeft.count == 0, "restoreBackupBytes left a temporary backup file");
    handle = call(@"openWallet", params);
    NSArray *afterReplace = [fm contentsOfDirectoryAtPath:byteRestored error:nil];
    check(![afterReplace containsObject:@".restore"] && ![afterReplace containsObject:@".restore-previous"], "Opening the restored wallet left staging directories");
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Identity changed after a replacing restore");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Replacing restore changed the address");
    check([call(@"backupInfo", @{@"handle":handle})[@"vssState"] isEqual:@"known-new"], "Replacing restore did not install its VSS state");
    call(@"closeWallet", @{@"handle":handle});
    unblockDeleting();
    handle = call(@"openWallet", params);
    check(![fm fileExistsAtPath:discarded], "The replaced wallet was not deleted later");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "The cleanup changed the restored wallet");
    call(@"closeWallet", @{@"handle":handle});
    check(keptWallets().count == 0, "A restore without keepReplaced kept the replaced wallet");

    // With keepReplaced, the replaced wallet is kept next to the restored one.
    NSMutableDictionary *keepReplace = [replace mutableCopy];
    keepReplace[@"keepReplaced"] = @YES;
    call(@"restoreBackupBytes", keepReplace);
    handle = call(@"openWallet", params);
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "A kept restore did not install the backup");
    call(@"closeWallet", @{@"handle":handle});
    check(![fm fileExistsAtPath:previous], "Keeping left the set-aside directory");
    check(![fm fileExistsAtPath:discarded], "The kept wallet was deleted");
    check(keptWallets().count == 1, "The replaced wallet was not kept");
    NSString *keptDir = [byteRestored stringByAppendingPathComponent:keptWallets()[0]];
    check([[NSString stringWithContentsOfFile:[keptDir stringByAppendingPathComponent:@"rgb-sdk-vss.json"] encoding:NSUTF8StringEncoding error:nil] isEqual:@"known-new"], "The kept wallet is not the replaced one");

    // A replacing restore killed after setting the wallet aside: open puts it back.
    [fm createDirectoryAtPath:previous withIntermediateDirectories:NO attributes:nil error:nil];
    check([fm moveItemAtPath:walletDir toPath:[previous stringByAppendingPathComponent:fingerprint] error:nil], "Could not simulate an interrupted restore");
    handle = call(@"openWallet", params);
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Open did not recover the set-aside wallet");
    check(![fm fileExistsAtPath:previous], "Recovery left the set-aside directory");
    call(@"closeWallet", @{@"handle":handle});
    // Killed after installing the new wallet: it opens, so open drops the old one.
    [fm createDirectoryAtPath:previous withIntermediateDirectories:NO attributes:nil error:nil];
    [fm copyItemAtPath:walletDir toPath:[previous stringByAppendingPathComponent:fingerprint] error:nil];
    handle = call(@"openWallet", params);
    check(![fm fileExistsAtPath:previous], "Recovery kept the replaced wallet");
    call(@"closeWallet", @{@"handle":handle});
    check(keptWallets().count == 1, "Recovery without keepReplaced kept the replaced wallet");
    // The same with keepReplaced: open keeps the old one aside.
    [fm createDirectoryAtPath:previous withIntermediateDirectories:NO attributes:nil error:nil];
    [fm copyItemAtPath:walletDir toPath:[previous stringByAppendingPathComponent:fingerprint] error:nil];
    [fm createFileAtPath:[previous stringByAppendingPathComponent:@"keep-replaced"] contents:[NSData data] attributes:nil];
    handle = call(@"openWallet", params);
    check(![fm fileExistsAtPath:previous], "Recovery left the set-aside directory");
    call(@"closeWallet", @{@"handle":handle});
    check(keptWallets().count == 2, "Recovery with keepReplaced did not keep the replaced wallet");

    // A kept wallet does not make a directory non-empty for a restore or a new wallet.
    NSString *keptOnly = [base stringByAppendingPathComponent:@"kept-only"];
    check([fm createDirectoryAtPath:keptOnly withIntermediateDirectories:NO attributes:nil error:nil], "Cannot create a directory");
    check([fm copyItemAtPath:keptDir toPath:[keptOnly stringByAppendingPathComponent:keptWallets()[0]] error:nil], "Cannot copy a kept wallet");
    call(@"restoreBackupBytes", @{@"backupBase64":exported, @"password":@"smoke-test-password", @"dataDir":keptOnly, @"replaceFingerprint":NSNull.null});
    NSMutableDictionary *keptParams = [params mutableCopy];
    keptParams[@"dataDir"] = keptOnly;
    handle = call(@"openWallet", keptParams);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "A restore next to a kept wallet did not open");
    call(@"closeWallet", @{@"handle":handle});
    check([fm fileExistsAtPath:[keptOnly stringByAppendingPathComponent:keptWallets()[0]]], "A restore removed a kept wallet");

    // restoreBackupBytes into an empty directory, as restoreBackup.
    NSString *bytesFresh = [base stringByAppendingPathComponent:@"bytes-fresh"];
    call(@"restoreBackupBytes", @{@"backupBase64":exported, @"password":@"smoke-test-password", @"dataDir":bytesFresh, @"replaceFingerprint":NSNull.null});
    params[@"dataDir"] = bytesFresh;
    handle = call(@"openWallet", params);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Identity changed after restoring bytes");
    call(@"closeWallet", @{@"handle":handle});

    // A local restore (from bytes or a file) of a backup that has a VSS state
    // inside: the wallet has none, so it cannot replace the server copy.
    NSString *stateFile = [base stringByAppendingPathComponent:@"with-state.backup"];
    [[[NSData alloc] initWithBase64EncodedString:withState options:0] writeToFile:stateFile atomically:YES];
    NSString *stateBytes = [base stringByAppendingPathComponent:@"state-bytes"];
    NSString *statePath = [base stringByAppendingPathComponent:@"state-file"];
    call(@"restoreBackupBytes", @{@"backupBase64":withState, @"password":@"smoke-test-password", @"dataDir":stateBytes, @"replaceFingerprint":NSNull.null, @"vssState":NSNull.null});
    call(@"restoreBackup", @{@"dataDir":statePath, @"backupPath":stateFile, @"password":@"smoke-test-password"});
    for (NSString *dir in @[stateBytes, statePath]) {
      params[@"dataDir"] = dir;
      handle = call(@"openWallet", params);
      check([address isEqual:call(@"getAddress", @{@"handle":handle})], "The backup with a VSS state did not restore");
      check([call(@"backupInfo", @{@"handle":handle})[@"vssState"] isEqual:NSNull.null], "A local restore brought a VSS state back");
      call(@"closeWallet", @{@"handle":handle});
    }
    params[@"dataDir"] = byteRestored;

    // Watch-only: public keys from the profile, no mnemonic.
    NSDictionary *profile = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:[restored stringByAppendingPathComponent:@"rgb-sdk-profile.json"]] options:0 error:nil];
    NSMutableDictionary *watch = [params mutableCopy];
    watch[@"dataDir"] = [base stringByAppendingPathComponent:@"watch"];
    watch[@"mnemonic"] = NSNull.null;
    watch[@"accountXpubVanilla"] = profile[@"accountXpubVanilla"];
    watch[@"accountXpubColored"] = profile[@"accountXpubColored"];
    watch[@"masterFingerprint"] = profile[@"masterFingerprint"];
    handle = call(@"openWallet", watch);
    check([identity isEqual:call(@"getWalletIdentity", @{@"handle":handle})], "Watch-only identity differs from the full wallet");
    check([address isEqual:call(@"getAddress", @{@"handle":handle})], "Watch-only address differs from the full wallet");
    call(@"closeWallet", @{@"handle":handle});
    // The same keys reopen the full wallet's storage watch-only.
    watch[@"dataDir"] = restored;
    call(@"closeWallet", @{@"handle":call(@"openWallet", watch)});
    // Mnemonic plus matching keys opens; mismatching keys are rejected before storage is touched.
    NSMutableDictionary *both = [watch mutableCopy];
    both[@"mnemonic"] = params[@"mnemonic"];
    call(@"closeWallet", @{@"handle":call(@"openWallet", both)});
    both[@"accountXpubColored"] = profile[@"accountXpubVanilla"];
    check([[RgbLibSwiftHelper execute:@"openWallet" params:both][@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "Mismatching public keys were accepted");
    NSMutableDictionary *none = [watch mutableCopy];
    none[@"accountXpubVanilla"] = NSNull.null;
    check([[RgbLibSwiftHelper execute:@"openWallet" params:none][@"error"][@"code"] isEqual:@"INVALID_CONFIG"], "A wallet opened without a mnemonic or public keys");
    [[NSFileManager defaultManager] removeItemAtPath:base error:nil];
    puts("Direct UniFFI: foreign-storage refusal, rejected-keys cleanup, wallet lifecycle, storage lock, invoice/history, send invoice checks, encrypted backup/restore (file and bytes) and watch-only open passed");
  }
  return 0;
}
