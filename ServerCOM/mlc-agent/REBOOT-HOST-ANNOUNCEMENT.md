# Annonce de l’adresse du canal reboot

L’agent activé détermine l’IPv4 source de la route vers Centrale au démarrage puis à chaque tentative. Il envoie uniquement cette adresse sur la connexion mTLS existante. Il ne lit pas le port ServerCOM ni le jeton reboot. Une adresse absente, mal formée, loopback, link-local, multicast ou réservée en classe E est refusée. Les annonces sont sérialisées. Après succès, elles sont renouvelées toutes les 30 secondes ; après échec, un nouvel essai a lieu après 5 secondes. Un message ancien exceptionnellement retardé peut temporairement écraser une annonce plus récente : le renouvellement doit corriger ensuite, sans garantie d’ordre absolu.

Centrale accepte uniquement le certificat d’appareil actif et lie la mise à jour à cet appareil. Elle vérifie que l’adresse annoncée correspond à l’adresse source du socket TLS, et ignore les en-têtes de proxy. Elle ne modifie que l’hôte dans l’URL existante, sans lire le jeton ; l’absence de canal ou une URL existante non reconnue entraîne un échec. La comparaison de source limite les redirections vers un tiers mais ne prouve pas que ServerCOM écoute sur le port conservé.

## Limites d’exploitation

* Le NAT source, un relais TCP ou un proxy entre l’agent et la terminaison TLS peuvent faire différer l’adresse annoncée et l’adresse observée : l’annonce est alors refusée. La réception du message ne démontre pas la joignabilité dans le sens Centrale vers Pi, notamment à travers un pare-feu ou un NAT.
* Sur une machine multi-interface, l’adresse choisie est celle de la route UDP vers Centrale, pas nécessairement celle de la route de retour ou du service HTTP. Un routage différent selon le protocole ou le port peut entraîner un refus. Les broadcasts dirigés dépendent du masque réseau et ne sont pas identifiables à partir de la seule adresse.
* Le port, le schéma, le chemin et les données d’authentification existants restent inchangés. Si le port ServerCOM change, un nouvel enrôlement ou une adaptation ultérieure du canal est nécessaire ; l’annonce IP ne le détecte pas.
* La compatibilité suppose que Centrale connaisse cette route ; une ancienne Centrale renvoie une erreur et l’agent réessaie sans interrompre ses autres fonctions. Mettre Centrale à niveau avant de compter sur les annonces.
