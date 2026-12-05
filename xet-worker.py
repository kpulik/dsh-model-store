"""One-shot anonymous native CAS reconstruction in an isolated, private cwd."""
import json
import os
import resource
import sys
import threading


def main():
    from hf_xet import PyXetDownloadInfo, download_files
    if sys.argv[1:] == ['--probe']:
        return
    # A dead Host closes the control pipe. Never orphan native transfers.
    def parent():
        os.read(3, 1)
        os._exit(1)
    threading.Thread(target=parent,daemon=True).start()
    meta=json.loads(sys.stdin.buffer.read(32769)); size=meta['size']
    if not isinstance(size,int) or not 0<size<=2**53-1: raise ValueError()
    resource.setrlimit(resource.RLIMIT_FSIZE,(size,size))
    transferred=0
    def progress(delta):
        nonlocal transferred
        transferred=min(size,transferred+max(0,int(delta)))
        os.write(3,(str(transferred)+'\n').encode('ascii'))
    grants=os.fdopen(4,'r+b',buffering=0); lock=threading.Lock()
    def refresh():
        with lock:
            grants.write(b'R'); line=grants.readline(32769)
            if not line.endswith(b'\n') or len(line)>32768: raise ValueError('Invalid grant')
            data=json.loads(line)
            return data['token'],data['exp']
    download_files([PyXetDownloadInfo('reconstructed',meta['hash'],size)],
                   endpoint='https://cas-server.xethub.hf.co',
                   token_info=refresh(),token_refresher=refresh,progress_updater=[progress])
    with open('reconstructed','rb') as f:
        if os.fstat(f.fileno()).st_size!=size: raise ValueError()
        # Node now streams the exact staged bytes into the existing verifier.

if __name__=='__main__':
    try: main()
    except Exception: sys.exit(1)
