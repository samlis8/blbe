// Reversible test double only. No access to the user's OS keychain.
module.exports = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: value => Buffer.from(value).reverse(),
  decryptString: bytes => bytes.reverse().toString()
};
