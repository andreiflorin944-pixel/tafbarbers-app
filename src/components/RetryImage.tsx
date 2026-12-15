import { useEffect, useState } from 'react';
import { Image, type ImageProps } from 'react-native';

/**
 * O poză de pe internet care, dacă nu se încarcă din prima, mai încearcă o dată cu o adresă nouă
 * (ca telefonul să n-o mai ia din memoria lui, unde poate a rămas un răspuns greșit). Abia apoi dă eroarea mai departe.
 */
export function RetryImage({ uri, onError, ...rest }: Omit<ImageProps, 'source'> & { uri: string }) {
  const [src, setSrc] = useState(uri);
  const [retried, setRetried] = useState(false);
  useEffect(() => {
    setSrc(uri);
    setRetried(false);
  }, [uri]);
  return (
    <Image
      {...rest}
      source={{ uri: src }}
      onError={(e) => {
        if (!retried) {
          setRetried(true);
          setSrc(`${uri}${uri.includes('?') ? '&' : '?'}r=${Date.now()}`);
          return;
        }
        onError?.(e);
      }}
    />
  );
}
